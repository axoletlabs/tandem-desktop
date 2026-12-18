import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { subtitleFailure } from '../core/playback/subtitles'
import type { SubtitleStyle } from '../core/playback/subtitles'
import { initialVideoState } from '../core/playback/video'
import type {
  TrackKind,
  VideoController,
  VideoLoad,
  VideoState,
  VideoSubtitle,
  VideoTrack,
} from '../core/playback/video'

interface NativeMpvState {
  ready: boolean
  /** The video output has presented a frame for this load. Absent on an older runtime. */
  frame?: boolean
  playing: boolean
  buffering: boolean
  ended: boolean
  position: number
  duration: number
  buffered: Array<{ start: number; end: number }>
  volume: number
  muted: boolean
  tracks: VideoTrack[]
  delayed: boolean
}

const POLL_INTERVAL = 250
// While no picture is on screen the opening art is still up, so follow the
// native player closely and lift it as soon as the first frame lands.
const OPENING_POLL_INTERVAL = 100
const MAX_POLL_FAILURES = 5
// A subtitle's row before mpv has it, as in the browser adapter.
const externalPrefix = 'external:'
let commandQueue: Promise<unknown> = Promise.resolve()

function command<T = void>(name: string, args?: Record<string, unknown>): Promise<T> {
  const result = commandQueue.then(() => invoke<T>(name, args))
  commandQueue = result.catch(() => undefined)
  return result
}

function errorText(error: unknown): string {
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  return 'Native playback failed.'
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** Probe the native bridge without creating a player. */
export async function mpvAvailable(): Promise<boolean> {
  if (!isTauri()) return false
  try {
    return await invoke<boolean>('mpv_available')
  } catch {
    return false
  }
}


/**
 * Native libmpv controller for the Windows desktop build. The video is drawn
 * by mpv in a child HWND below the transparent WebView, so React keeps the
 * controls, sheets and title bar while mpv owns decoding and presentation.
 */
export function createMpvVideo(): VideoController {
  const listeners = new Set<() => void>()
  let state: VideoState = { ...initialVideoState }
  let lastSerialized = ''
  let timer: number | undefined
  let generation = 0
  let pollFailures = 0
  let initializing: Promise<void> | undefined
  let initialized = false
  let closed = false
  let hasSource = false
  let subtitleStyle: SubtitleStyle | undefined
  // Settings applied before the native context exists are replayed once
  // mpv_init finishes instead of failing as "not initialized" commands.
  let pendingVolume = 1
  let pendingMuted = false
  // Subtitles the addons offer for this load. mpv has one only after someone
  // picks it; until then the sheet lists it as a row of its own.
  let subtitles: VideoSubtitle[] = []
  let loaded: VideoTrack[] = []
  // A subtitle's URL and the track mpv gave it, for this load.
  const added = new Map<string, string>()
  const downloading = new Set<string>()
  const failed = new Set<string>()
  // Bumped by every load, so an add that answers after the stream has changed is dropped.
  let loads = 0

  function commit(next: VideoState) {
    if (closed) return
    const serialized = JSON.stringify(next)
    if (serialized === lastSerialized) return
    state = next
    lastSerialized = serialized
    for (const listener of listeners) listener()
  }

  function fail(error: unknown) {
    commit({ ...state, buffering: false, playing: false, error: errorText(error) })
  }

  function readTrack(track: VideoTrack): VideoTrack | undefined {
    if (track.kind !== 'audio' && track.kind !== 'subtitle') return undefined
    if (typeof track.id !== 'string' || !track.id) return undefined
    const url = typeof track.url === 'string' && track.url ? track.url : undefined
    return {
      id: track.id,
      kind: track.kind,
      label: typeof track.label === 'string' && track.label ? track.label : track.id,
      language: typeof track.language === 'string' && track.language ? track.language : undefined,
      selected: Boolean(track.selected),
      ...(url ? { url } : {}),
    }
  }

  /** True when mpv already holds this subtitle: by the file it came from, or by the add that put it there. */
  function holdsSubtitle(track: VideoTrack, subtitle: VideoSubtitle): boolean {
    if (track.kind !== 'subtitle') return false
    return (track.url !== undefined && track.url === subtitle.url) || added.get(subtitle.url) === track.id
  }

  /** mpv's tracks, then a row for every subtitle it does not have yet. */
  function trackRows(): VideoTrack[] {
    return [
      ...loaded,
      ...subtitles
        .filter((subtitle) => !loaded.some((track) => holdsSubtitle(track, subtitle)))
        .map((subtitle): VideoTrack => ({
          id: `${externalPrefix}${subtitle.id}`,
          kind: 'subtitle',
          label: subtitle.label,
          language: subtitle.language,
          selected: false,
          ...(downloading.has(subtitle.url) ? { loading: true } : {}),
          ...(failed.has(subtitle.url) ? { error: subtitleFailure } : {}),
        })),
    ]
  }

  function fromNative(native: NativeMpvState): VideoState {
    const duration = Math.max(0, finite(native.duration))
    const buffered = Array.isArray(native.buffered)
      ? native.buffered
          .map((range) => ({
            start: Math.max(0, finite(range?.start)),
            end: Math.max(0, finite(range?.end)),
          }))
          .filter((range) => range.end > range.start)
      : []
    loaded = Array.isArray(native.tracks)
      ? native.tracks.map(readTrack).filter((track): track is VideoTrack => track !== undefined)
      : []

    return {
      ready: Boolean(native.ready),
      // Before the runtime reported frames, a running clock was the only sign
      // that the picture had arrived.
      frame: native.frame === undefined ? Boolean(native.ready) && finite(native.position) > 0 : Boolean(native.frame),
      playing: Boolean(native.playing),
      buffering: Boolean(native.buffering) || (hasSource && !native.ready),
      ended: Boolean(native.ended),
      position: clamp(finite(native.position), 0, duration > 0 ? duration : Number.MAX_SAFE_INTEGER),
      duration,
      buffered,
      volume: clamp(finite(native.volume, 1), 0, 1),
      muted: Boolean(native.muted),
      tracks: trackRows(),
      delayed: native.delayed,
    }
  }

  async function poll() {
    const current = generation
    try {
      const native = await command<NativeMpvState>('mpv_state')
      if (closed || current !== generation) return
      pollFailures = 0
      commit(fromNative(native))
    } catch (error) {
      if (closed || current !== generation) return
      pollFailures += 1
      fail(error)
      if (pollFailures >= MAX_POLL_FAILURES) {
        stopPolling()
        return
      }
    }
    if (!closed && current === generation) {
      timer = window.setTimeout(() => { void poll() }, state.frame ? POLL_INTERVAL : OPENING_POLL_INTERVAL)
    }
  }

  function startPolling() {
    if (closed) return
    stopPolling()
    generation += 1
    void poll()
  }

  function stopPolling() {
    generation += 1
    pollFailures = 0
    if (timer !== undefined) {
      window.clearTimeout(timer)
      timer = undefined
    }
  }

  function ensureInit(): Promise<void> {
    if (closed) return Promise.reject(new Error('The native player is closed.'))
    if (!isTauri()) {
      return Promise.reject(new Error('Native mpv playback needs Tandem for Windows.'))
    }
    if (!initializing) {
      const label = getCurrentWindow().label
      initializing = command('mpv_init', { windowLabel: label }).then(
        () => {
          if (closed) return
          initialized = true
          void command('mpv_set_volume', { volume: pendingVolume }).catch(() => undefined)
          void command('mpv_set_muted', { muted: pendingMuted }).catch(() => undefined)
          if (subtitleStyle) {
            void command('mpv_set_subtitle_style', { style: subtitleStyle }).catch(() => undefined)
          }
        },
        (error) => {
          initializing = undefined
          throw new Error(errorText(error))
        },
      )
    }
    return initializing
  }

  async function load(source: VideoLoad) {
    if (closed) return
    hasSource = true
    stopPolling()
    loads += 1
    subtitles = source.subtitles ?? []
    loaded = []
    added.clear()
    downloading.clear()
    failed.clear()
    commit({
      ...state,
      ready: false,
      frame: false,
      playing: false,
      buffering: true,
      ended: false,
      position: Math.max(0, finite(source.position)),
      duration: 0,
      buffered: [],
      tracks: trackRows(),
      delayed: false,
      error: undefined,
    })

    try {
      await ensureInit()
      if (closed) return
      await command('mpv_load', {
        request: {
          url: source.url,
          headers: source.headers ?? {},
          autoplay: source.autoplay ?? true,
          position: source.position ?? null,
          subtitles: source.subtitles ?? [],
        },
      })
      startPolling()
    } catch (error) {
      hasSource = false
      fail(error)
      throw new Error(errorText(error))
    }
  }

  async function play() {
    if (closed) return
    try {
      await ensureInit()
      if (closed) return
      await command('mpv_play')
      // Unpaused is not yet playing: until the first frame the control shows
      // the opening state, not a pause button over a blank picture.
      const opening = state.frame === false
      commit({ ...state, playing: !opening, buffering: opening ? true : state.buffering, ended: false })
      startPolling()
    } catch (error) {
      fail(error)
      throw new Error(errorText(error))
    }
  }

  function pause() {
    if (!initialized || closed) return
    commit({ ...state, playing: false, buffering: state.frame === false ? false : state.buffering })
    if (!initialized) return
    void command('mpv_pause').catch(fail)
  }

  function seek(seconds: number) {
    if (!initialized || closed || !Number.isFinite(seconds)) return
    const position = Math.max(0, seconds)
    commit({
      ...state,
      position: state.duration > 0 ? clamp(position, 0, state.duration) : position,
    })
    if (!initialized) return
    void command('mpv_seek', { seconds: position }).catch(fail)
  }

  function setRate(rate: number) {
    if (!initialized || closed || !Number.isFinite(rate) || rate <= 0 || !initialized) return
    void command('mpv_set_rate', { rate }).catch(fail)
  }

  function setVolume(volume: number) {
    if (closed || !Number.isFinite(volume)) return
    const next = clamp(volume, 0, 1)
    pendingVolume = next
    commit({ ...state, volume: next })
    if (!initialized) return
    void command('mpv_set_volume', { volume: next }).catch(fail)
  }

  function setMuted(muted: boolean) {
    if (closed) return
    pendingMuted = muted
    commit({ ...state, muted })
    if (!initialized) return
    void command('mpv_set_muted', { muted }).catch(fail)
  }

  function selectTrack(kind: TrackKind, id: string | null) {
    if (!initialized || closed) return
    if (kind === 'subtitle' && id?.startsWith(externalPrefix)) {
      void addSubtitle(id.slice(externalPrefix.length))
      return
    }
    // Another pick is a new decision: whatever failed before is no longer worth saying.
    if (kind === 'subtitle') failed.clear()
    commit({
      ...state,
      tracks: trackRows().map((track) => track.kind === kind
        ? { ...track, selected: track.id === id }
        : track),
    })
    void command('mpv_select_track', { kind, id }).catch(fail)
  }

  /**
   * Loads a subtitle mpv does not have yet, or switches to it at once when it
   * is already in. The download is one `sub-add` outside the poll's queue, so
   * the picture and the clock keep going while the row shows it is loading.
   */
  async function addSubtitle(subtitleId: string) {
    const subtitle = subtitles.find((item) => item.id === subtitleId)
    if (!subtitle || closed) return
    if (downloading.has(subtitle.url)) return
    failed.clear()
    const current = loaded.find((track) => holdsSubtitle(track, subtitle))
    if (current) {
      selectTrack('subtitle', current.id)
      return
    }

    const run = loads
    downloading.add(subtitle.url)
    commit({ ...state, tracks: trackRows() })
    try {
      const track = await invoke<VideoTrack>('mpv_add_subtitle', { subtitle })
      if (closed || run !== loads) return
      // mpv has already switched to it. Show that now rather than at the next poll.
      const fresh = readTrack(track)
      if (fresh) {
        added.set(subtitle.url, fresh.id)
        loaded = [
          ...loaded.filter((item) => item.id !== fresh.id || item.kind !== fresh.kind)
            .map((item) => item.kind === 'subtitle' ? { ...item, selected: false } : item),
          { ...fresh, selected: true },
        ]
      }
    } catch {
      if (closed || run !== loads) return
      failed.add(subtitle.url)
    } finally {
      downloading.delete(subtitle.url)
    }
    commit({ ...state, tracks: trackRows() })
  }

  function setSubtitleStyle(style: SubtitleStyle) {
    if (closed) return
    subtitleStyle = style
    if (!initialized) return
    void command('mpv_set_subtitle_style', { style }).catch(fail)
  }

  let repaintTimer: number | undefined
  function resized() {
    window.clearTimeout(repaintTimer)
    // Let WebView2 and the child window finish resizing before presenting.
    repaintTimer = window.setTimeout(() => {
      if (!closed && state.ready && !state.playing) {
        void command('mpv_redraw').catch(() => undefined)
      }
    }, 150)
  }
  window.addEventListener('resize', resized)

  function close() {
    if (closed) return
    closed = true
    window.removeEventListener('resize', resized)
    window.clearTimeout(repaintTimer)
    stopPolling()
    listeners.clear()
    state = { ...initialVideoState }
    lastSerialized = ''
    hasSource = false
    if (initializing) void command('mpv_close').catch(() => undefined)
  }

  return {
    load,
    subscribe(listener) {
      if (closed) return () => undefined
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getState: () => state,
    play,
    pause,
    seek,
    setRate,
    setVolume,
    setMuted,
    selectTrack,
    setSubtitleStyle,
    close,
  }
}
