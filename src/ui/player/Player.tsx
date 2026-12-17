import { playbackCheckpoints } from '../../core/library/playbackProgress'
import type { Checkpoint } from '../../core/library/playbackProgress'
import { observePlayback } from '../../native/telemetryObserver'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { playbackSourceKey, videoSubtitles } from '../../core/playback/source'
import type { PlayableTitle } from '../../core/playback/source'
import { readSubtitleStyle } from '../../core/playback/subtitles'
import type { SubtitleStyle } from '../../core/playback/subtitles'
import { playbackCorrection } from '../../core/playback/timeline'
import { initialVideoState } from '../../core/playback/video'
import type { VideoController, VideoState } from '../../core/playback/video'
import type { StreamSource } from '../../core/models/stremio'
import type { GuestRequest, MovieRequest, PlaybackSnapshot, RoomSession } from '../../core/room/roomModels'
import type { WatchRoom } from '../../core/room/watchRoom'
import { magnetFor } from '../../core/sources/torrentEngine'
import type { TorrentHandle, TorrentStatus } from '../../core/sources/torrentEngine'
import type { CatalogRepository } from '../../core/stremio/catalogRepository'
import { mark } from '../../native/timing'
import { native } from '../../native'
import type { SharedRoom } from '../../native/computer'
import { capabilitiesOf } from '../../native/types'
import type { LanMediaLease } from '../../native/types'
import type { WebKitVideoElement } from '../../native/webCapabilities'
import { Feedback } from '../components/Feedback'
import { Sources } from '../screens/Sources'
import { computerProblem, torrentsAvailable } from '../useTorrentsAvailable'
import { browserFileError, indexWait, startupRetry, startupStatus } from './startupStatus'
import { PlayerChrome } from './PlayerChrome'
import { SubtitleAppearance } from './SubtitleAppearance'
import { TogetherPanel } from './TogetherPanel'
import { TrackSheet } from './TrackSheet'
import './player.css'
import './playerSurface.css'

export type PlaybackPurpose = 'solo' | 'host' | 'guest'
type Sheet = 'audio' | 'subtitle' | 'appearance' | 'together' | 'sources'

interface PlayerProps {
  selection: PlayableTitle
  purpose: PlaybackPurpose
  room: WatchRoom
  session: RoomSession
  repository: CatalogRepository
  onBack: () => void
  onRoom: () => void
  onBrowseRequest: (movie: MovieRequest) => void
  onSource: (source: StreamSource, title: PlayableTitle) => string | void
  onCheckpoint?: (selection: PlayableTitle, state: Checkpoint) => void
}

interface ReadySource {
  torrent?: TorrentHandle
  sharedUrl?: string
  /** The host's stream on the relay, for guests who cannot play a torrent. */
  engine?: SharedRoom
}

const controlDelayMs = 2_500
const subtitlePreference = 'subtitle-appearance'
const volumePreference = 'player-volume'

function savedVolume(): number {
  const saved = native.preferences.get(volumePreference)
  return saved !== null && Number.isFinite(Number(saved)) ? Math.max(0, Math.min(1, Number(saved))) : 1
}

function playbackError(error: unknown): string {
  if (typeof error === 'string') return error
  return error instanceof Error ? error.message : 'The video could not load.'
}

export function Player(props: PlayerProps) {
  // The caller keys this surface to a source. Later room clock frames update the session only.
  const [selection] = useState(props.selection)
  const { purpose, room, session, repository, onBack, onRoom, onBrowseRequest, onSource, onCheckpoint } = props
  const guest = purpose === 'guest'
  const host = purpose === 'host'
  const live = session.phase === 'live'
  const lanHost = host && session.local ? session.hostAddress ?? '127.0.0.1' : undefined
  const videoElement = useRef<HTMLVideoElement>(null)
  const surface = useRef<HTMLElement>(null)
  const controller = useRef<VideoController | undefined>(undefined)
  const roomFile = guest && selection.source.kind === 'direct' && session.lastState?.engineUrl === selection.source.url
    ? session.lastState : undefined
  const guestFormatError = browserFileError(roomFile)
  const hostProgress = useRef<number | undefined>(undefined)
  const hostSeq = useRef(room.getSession().lastState?.seq ?? 0)
  const nextSequence = useCallback(() => ++hostSeq.current, [])
  const sendSnapshot = useRef<(() => void) | undefined>(undefined)
  const loadedMedia = useRef<ReadySource | undefined>(undefined)
  const initialSync = useRef(true)
  const pendingControl = useRef(false)
  const immersive = useRef({ fullscreen: false, picture: false })
  const timer = useRef<number | undefined>(undefined)

  const [state, setState] = useState<VideoState>(initialVideoState)
  const [torrentStatus, setTorrentStatus] = useState<TorrentStatus>()
  const [attached, setAttached] = useState(false)
  const [embedded, setEmbedded] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState<string>()
  const [interactionError, setInteractionError] = useState<string>()
  const [visible, setVisible] = useState(true)
  const [sheet, setSheet] = useState<Sheet>()
  const [fullscreen, setFullscreen] = useState(false)
  const [picture, setPicture] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [shownResult, setShownResult] = useState<RoomSession['lastResult']>()
  const [style, setStyle] = useState(() => readSubtitleStyle(native.preferences.get(subtitlePreference)))
  const currentStyle = useRef(style)

  useEffect(() => {
    const mountedVideo = videoElement.current
    if (!mountedVideo) return
    const element = mountedVideo
    const abort = new AbortController()
    let open: VideoController | undefined
    let torrent: TorrentHandle | undefined
    let lanMedia: LanMediaLease | undefined
    let sharing: Promise<SharedRoom | undefined> | undefined
    let unsubscribe: (() => void) | undefined
    let stopMeter: (() => void) | undefined
    let statusTimer: number | undefined
    const nextCheckpoint = playbackCheckpoints()
    let prepared = false
    initialSync.current = true
    loadedMedia.current = undefined
    hostProgress.current = undefined

    function stopLanMedia() {
      if (!lanMedia) return
      const { id } = lanMedia
      lanMedia = undefined
      void native.lanMedia?.close(id).catch(() => undefined)
    }

    /** Ends the room's stream on the relay when the host leaves the player. */
    function stopRoomShare() {
      // The room can close before either the video or the share finishes opening.
      void sharing?.then((shared) => {
        if (shared) void native.computerServer?.unshareRoom?.(shared.id).catch(() => undefined)
      })
      sharing = undefined
    }

    function stopTorrent() {
      window.clearTimeout(statusTimer)
      if (!torrent) return
      const { id } = torrent
      torrent = undefined
      void native.engine.stop(id).catch(() => undefined)
    }

    async function readTorrent(id: string) {
      const status = await native.engine.status(id).catch(() => undefined)
      if (abort.signal.aborted || torrent?.id !== id) return
      const formatError = browserFileError(status)
      if (formatError) {
        setError(formatError)
        abort.abort()
        open?.close()
        stopTorrent()
        return
      }
      if (status?.phase === 'error') {
        // Through a computer, the status says what became of the stream: the phone was forgotten,
        // or the computer fell silent.
        setError(native.computer && status.message ? status.message : 'The torrent stopped. Try another source.')
        stopRoomShare()
        stopTorrent()
        return
      }
      if (status) {
        hostProgress.current = status.progress
        setTorrentStatus({ ...status, indexAtEnd: status.indexAtEnd ?? torrent.indexAtEnd })
      }
      statusTimer = window.setTimeout(() => { void readTorrent(id) }, 1_000)
    }

    function checkpoint(current: VideoState, closing = false) {
      if (guest || !selection.library || !onCheckpoint) return
      const progress = nextCheckpoint(current, closing)
      if (progress) onCheckpoint(selection, progress)
    }

    async function prepare() {
      try {
        if (guestFormatError) throw new Error(guestFormatError)
        const { source } = selection
        const subtitles = selection.media
          ? repository.subtitles(selection.media.type, selection.media.id, abort.signal).catch(() => [])
          : []
        if (source.kind === 'torrent') {
          if (!torrentsAvailable()) {
            throw new Error(native.computer
              ? computerProblem(native.computer.getState())
              : 'Torrent streams play in Tandem for Windows or Android.')
          }
          torrent = await native.engine.start(source.request, abort.signal)
          if (abort.signal.aborted) {
            stopTorrent()
            return
          }
          const formatError = browserFileError(torrent)
          if (formatError) throw new Error(formatError)
          if (torrent.indexAtEnd) {
            setTorrentStatus({ phase: 'ready', indexAtEnd: true, progress: 0, peers: 0, downloadBytesPerSecond: 0 })
          }
          void readTorrent(torrent.id)
          // "Watch together" over the relay: a guest that cannot play a torrent reads this
          // computer's file through it. Asked for now, without holding up the host's own playback.
          if (host && !lanHost && native.computerServer?.shareRoom) {
            sharing = native.computerServer.shareRoom({
              room: room.getSession().code, magnet: magnetFor(source.request), fileIdx: torrent.fileIdx, filename: source.request.filename ?? null,
            }).catch(() => undefined)
          }
        }
        const href = source.kind === 'direct' ? source.url : torrent?.url
        if (!href) throw new Error('The stream could not open.')
        if (lanHost && href.startsWith('http:') && native.lanMedia) {
          lanMedia = await native.lanMedia.open(href, lanHost)
          if (abort.signal.aborted) {
            stopLanMedia()
            return
          }
        }
        const { controller: next, embedded: nativeSurface } = await native.video(element)
        if (abort.signal.aborted) {
          next.close()
          return
        }
        open = next
        controller.current = next
        stopMeter = observePlayback(native.telemetry, next, selection.media)
        setEmbedded(nativeSurface)
        setAttached(true)
        unsubscribe = next.subscribe(() => {
          const current = next.getState()
          setState(current)
          checkpoint(current)
        })
        next.setVolume(savedVolume())
        next.setSubtitleStyle(currentStyle.current)
        const subtitleOptions = await subtitles
        if (abort.signal.aborted) return
        mark('subtitles-ready')
        const options = new Map((selection.subtitles ?? []).map((track) => [track.url, track]))
        for (const track of videoSubtitles(subtitleOptions)) options.set(track.url, options.get(track.url) ?? track)
        const snapshot = room.getSession().lastState
        const sameSource = snapshot && (source.kind === 'direct' ? (snapshot.streamUrl === source.url || snapshot.engineUrl === source.url) : snapshot.infoHash === source.request.infoHash)
        const resume = purpose !== 'solo' && sameSource ? room.targetPosition(snapshot) : selection.resumeAt
        const ready: ReadySource = { torrent, sharedUrl: lanMedia?.url ?? (source.kind === 'direct' ? source.url : undefined) }
        loadedMedia.current = ready
        if (sharing) {
          void sharing.then((shared) => {
            // The player left, or the computer could not share: the guests keep to the torrent.
            if (!shared || !sharing) return
            ready.engine = shared
            sendSnapshot.current?.()
          })
        }
        prepared = true
        mark('video-load')
        await next.load({
          url: href, headers: source.kind === 'direct' ? source.headers : undefined,
          subtitles: [...options.values()], autoplay: !guest && native.preferences.get('player-autoplay') !== 'off', position: resume,
        })
      } catch (reason) {
        stopLanMedia()
        stopRoomShare()
        stopTorrent()
        if (!abort.signal.aborted) setError(playbackError(reason))
      }
    }

    void prepare()
    return () => {
      abort.abort()
      unsubscribe?.()
      stopMeter?.()
      if (open) checkpoint(open.getState(), true)
      const previous = room.getSession().lastState
      if (host && prepared && previous && open?.getState().playing) {
        room.broadcast({ ...previous, position: open.getState().position, playing: false, seq: nextSequence() })
      }
      open?.close()
      if (controller.current === open) controller.current = undefined
      stopLanMedia()
      stopRoomShare()
      stopTorrent()
    }
  }, [repository, selection, room, guest, guestFormatError, host, lanHost, purpose, attempt, nextSequence, onCheckpoint])

  const follow = useCallback((snapshot: PlaybackSnapshot, force = false) => {
    const video = controller.current
    if (!video || !loadedMedia.current) return
    const view = video.getState()
    if (!view.ready) return
    const playing = snapshot.playing && !snapshot.buffering
    const target = playing ? room.targetPosition(snapshot) : snapshot.position
    const correction = playbackCorrection(target, view.position, view.duration, playing, force || initialSync.current)
    if (correction.seek !== undefined) video.seek(correction.seek)
    video.setRate(correction.rate)
    initialSync.current = false
    if (!playing) {
      if (view.playing) video.pause()
      setBlocked(false)
    } else if (!view.playing) {
      void video.play().then(() => setBlocked(false), () => setBlocked(true))
    }
  }, [room])

  useEffect(() => {
    if (!guest) return
    if (!live || session.lastState?.end) {
      if (controller.current?.getState().playing) controller.current.pause()
      return
    }
    if (session.lastState) follow(session.lastState)
  }, [guest, live, session.lastState, follow, state.ready])

  useEffect(() => {
    if (!host || !live || !attached) return
    const video = controller.current
    if (!video) return
    let previous: PlaybackSnapshot | undefined

    function broadcast(force: boolean) {
      const prepared = loadedMedia.current
      const view = video?.getState()
      if (!prepared || !view?.ready) return
      const roomSource = selection.source
      const now = Date.now()
      const expected = previous ? previous.position + (previous.playing ? (now - previous.at) / 1000 : 0) : 0
      if (!force && previous && previous.playing === view.playing && previous.buffering === view.buffering
        && Math.abs(expected - view.position) < (view.playing ? .65 : .02)) return

      previous = {
        infoHash: roomSource.kind === 'torrent' ? roomSource.request.infoHash : '',
        fileIdx: prepared.torrent?.fileIdx ?? 0,
        title: selection.title, poster: selection.poster,
        playing: view.playing, position: view.position, at: now, end: false,
        streamUrl: prepared.sharedUrl,
        engineUrl: prepared.engine?.url,
        indexAtEnd: prepared.engine?.indexAtEnd,
        browserPlayable: prepared.engine?.browserPlayable,
        // A tail-indexed share kept the host's file. A fast-start sibling needs no wait message.
        engineProgress: prepared.engine?.indexAtEnd ? hostProgress.current : undefined,
        filename: roomSource.kind === 'torrent' ? roomSource.request.filename : undefined,
        trackers: roomSource.kind === 'torrent' ? (roomSource.request.trackers ?? []) : [],
        buffering: view.buffering, seq: nextSequence(),
      }
      room.broadcast(previous)
    }

    const unsubscribe = video.subscribe(() => broadcast(false))
    const interval = window.setInterval(() => broadcast(true), 2_000)
    sendSnapshot.current = () => broadcast(true)
    broadcast(true)
    return () => {
      unsubscribe()
      sendSnapshot.current = undefined
      window.clearInterval(interval)
    }
  }, [host, live, attached, attempt, selection, room, nextSequence])

  const reveal = useCallback(() => {
    window.clearTimeout(timer.current)
    setVisible(true)
    if (!state.playing) return
    timer.current = window.setTimeout(() => {
      const player = surface.current
      const focused = document.activeElement
      if (player?.querySelector('.player-chrome :active, .player-chrome .is-scrubbing')) return
      // WebView2 can keep :focus-visible on Play after using F or Escape.
      // Return shortcuts to the surface before hiding its focused control.
      if (focused?.closest('.player-chrome') && player?.contains(focused)) {
        player.focus({ preventScroll: true })
      }
      setVisible(false)
    }, controlDelayMs)
  }, [state.playing])

  useEffect(() => {
    reveal()
    return () => window.clearTimeout(timer.current)
  }, [reveal])

  useEffect(() => {
    const element = surface.current
    const video: WebKitVideoElement | null = videoElement.current
    const mode = immersive.current
    const webPlatform = capabilitiesOf(native).platform === 'web'
    element?.focus()
    const changed = () => {
      const next = document.fullscreenElement === surface.current
      if (webPlatform || !native.window.canPictureInPicture) {
        immersive.current.fullscreen = next
        setFullscreen(next)
      }
    }
    const onWebkitBeginFullscreen = () => {
      immersive.current.fullscreen = true
      setFullscreen(true)
    }
    const onWebkitEndFullscreen = () => {
      immersive.current.fullscreen = false
      setFullscreen(false)
    }
    const onEnterPiP = () => {
      immersive.current.picture = true
      setPicture(true)
    }
    const onLeavePiP = () => {
      immersive.current.picture = false
      setPicture(false)
    }
    const onPresentationMode = () => {
      const presentation = video?.webkitPresentationMode
      const inPiP = presentation === 'picture-in-picture'
      const inFs = presentation === 'fullscreen'
      immersive.current.picture = inPiP
      setPicture(inPiP)
      if (webPlatform) {
        immersive.current.fullscreen = inFs
        setFullscreen(inFs)
      }
    }
    document.addEventListener('fullscreenchange', changed)
    video?.addEventListener('webkitbeginfullscreen', onWebkitBeginFullscreen)
    video?.addEventListener('webkitendfullscreen', onWebkitEndFullscreen)
    video?.addEventListener('enterpictureinpicture', onEnterPiP)
    video?.addEventListener('leavepictureinpicture', onLeavePiP)
    video?.addEventListener('webkitpresentationmodechanged', onPresentationMode)
    return () => {
      document.removeEventListener('fullscreenchange', changed)
      video?.removeEventListener('webkitbeginfullscreen', onWebkitBeginFullscreen)
      video?.removeEventListener('webkitendfullscreen', onWebkitEndFullscreen)
      video?.removeEventListener('enterpictureinpicture', onEnterPiP)
      video?.removeEventListener('leavepictureinpicture', onLeavePiP)
      video?.removeEventListener('webkitpresentationmodechanged', onPresentationMode)
      const restore = mode.picture ? native.window.setPictureInPicture(false, video) : Promise.resolve()
      if (element && mode.fullscreen) void restore.then(() => native.window.setFullscreen(element, false, video)).catch(() => undefined)
      else void restore.catch(() => undefined)
    }
  }, [])

  useEffect(() => {
    // Removing a modal dialog can return keyboard focus to the document body.
    if (!sheet && document.activeElement === document.body) surface.current?.focus()
  }, [sheet])

  // A failed relay stream can still have buffered video playing behind the error. Keep Back available.
  const chromeVisible = visible || !state.playing || Boolean(error || state.error)
  useEffect(() => {
    currentStyle.current = style
    native.preferences.set(subtitlePreference, JSON.stringify(style))
  }, [style])

  useEffect(() => {
    const video = controller.current
    if (!video) return
    if (!embedded || !chromeVisible || sheet || picture) {
      video.setSubtitleStyle(style)
      return
    }
    // Match PlayerScreen's timeline inset for captions drawn by mpv itself.
    // The user's actual position is restored with the immersive view.
    const inset = () => {
      const height = Math.max(1, window.innerHeight)
      const timeline = surface.current?.querySelector('.player-progress')?.getBoundingClientRect()
      const heading = surface.current?.querySelector('.player-top')?.getBoundingClientRect()
      if (!timeline || !heading) return
      // Leave space for the scrub time above the timeline.
      const bottom = (timeline.top - 56) / height * 100
      const top = (heading.bottom + 48) / height * 100
      const position = Math.min(bottom, Math.max(top, style.position))
      video.setSubtitleStyle({ ...style, position })
    }
    inset()
    let pending: number | undefined
    const resize = () => {
      window.clearTimeout(pending)
      pending = window.setTimeout(inset, 100)
    }
    window.addEventListener('resize', resize)
    return () => {
      window.clearTimeout(pending)
      window.removeEventListener('resize', resize)
    }
  }, [style, embedded, attached, chromeVisible, sheet, picture])

  useEffect(() => {
    if (!guest || !session.lastResult) return
    const show = window.setTimeout(() => setShownResult(session.lastResult), 0)
    const hide = window.setTimeout(() => setShownResult(undefined), 4_000)
    return () => { window.clearTimeout(show); window.clearTimeout(hide) }
  }, [guest, session.lastResult])

  function playing() {
    const video = controller.current
    if (!video) return
    if (guest) {
      if (blocked && session.lastState?.playing) {
        follow(session.lastState, true)
      } else {
        room.request(session.lastState?.playing ? 'pause' : 'play')
      }
    } else if (video.getState().playing) {
      video.pause()
    } else {
      void video.play().catch(() => setInteractionError('Playback could not start.'))
    }
  }

  function seek(seconds: number) {
    if (!guest) controller.current?.seek(seconds)
  }

  function mute() {
    const video = controller.current
    if (video) video.setMuted(!video.getState().muted)
  }

  function changeVolume(value: number) {
    native.preferences.set(volumePreference, String(value))
    controller.current?.setVolume(value)
  }

  async function changeWindow(kind: 'fullscreen' | 'picture') {
    const element = surface.current
    if (!element || pendingControl.current) return
    pendingControl.current = true
    try {
      if (kind === 'fullscreen') {
        const next = !immersive.current.fullscreen
        const caps = capabilitiesOf(native)
        const webkitOnly = caps.platform === 'web' && !caps.elementFullscreen && caps.systemVideoFullscreen
        await native.window.setFullscreen(element, next, videoElement.current)
        // iOS system fullscreen reports its real state via webkitbeginfullscreen/webkitendfullscreen.
        if (!webkitOnly) {
          immersive.current.fullscreen = next
          setFullscreen(next)
        }
      } else {
        const next = !immersive.current.picture
        await native.window.setPictureInPicture(next, videoElement.current)
        immersive.current.picture = next
        setPicture(next)
      }
    } catch (reason) {
      setInteractionError(playbackError(reason))
    } finally {
      pendingControl.current = false
    }
  }

  async function close(leavePlayer: () => void) {
    if (pendingControl.current) return
    pendingControl.current = true
    try {
      if (immersive.current.picture) await native.window.setPictureInPicture(false, videoElement.current)
      if (surface.current && immersive.current.fullscreen) await native.window.setFullscreen(surface.current, false, videoElement.current)
      immersive.current.picture = false
      immersive.current.fullscreen = false
      leavePlayer()
    } catch (reason) {
      setInteractionError(playbackError(reason))
    } finally {
      pendingControl.current = false
    }
  }

  async function answer(request: GuestRequest, accepted: boolean) {
    if (!accepted) {
      room.resolve(request.id, false, 'The host declined the request.')
      return
    }
    try {
      if (request.kind === 'pause') controller.current?.pause()
      if (request.kind === 'play') await controller.current?.play()
      room.resolve(request.id, true, 'The host accepted your request.')
      const movie = request.payload
      if (request.kind === 'movie' && movie) await close(() => onBrowseRequest(movie))
    } catch {
      room.resolve(request.id, false, 'The host could not start playback.')
    }
  }

  function retry() {
    setError(undefined)
    setState(initialVideoState)
    setAttached(false)
    setTorrentStatus(undefined)
    setAttempt((value) => value + 1)
  }

  const failure = error || interactionError || state.error
  const failed = Boolean(state.error || error)
  // The title's art covers the video output until a picture is on screen, so the
  // poster never gives way to a blank window while the stream comes up.
  const presented = Boolean(state.frame) || state.ended
  // Starting is unpaused with nothing shown yet: it reads as an opening, never
  // as a pause button over a blank window.
  const starting = !presented && state.buffering
  const [unavailable, setUnavailable] = useState<string>()
  const backdrop = selection.background === unavailable ? undefined : selection.background
  const openingArtwork = backdrop || selection.poster
  const canFullscreen = native.window.canFullscreen ?? true
  const showAudioTrack = !state.nativeHls || state.tracks.some((track) => track.kind === 'audio')
  const soloBlocked = !guest && Boolean(state.autoplayBlocked) && !state.playing
  return (
    <section className={`player-surface${embedded && state.ready ? ' player-surface--embedded' : ''}${picture ? ' player-surface--picture' : ''}`}
      role="dialog" aria-modal="true" aria-label="Player" ref={surface} tabIndex={-1}
      onPointerMove={(event) => { if (event.pointerType !== 'touch') reveal() }}
      onPointerDown={(event) => {
        if (event.pointerType === 'touch' && state.playing && !(event.target instanceof Element && event.target.closest('button, input, select, dialog'))) {
          if (visible) {
            window.clearTimeout(timer.current)
            setVisible(false)
          } else {
            reveal()
          }
          return
        }
        reveal()
      }}
      onPointerUp={(event) => { if (event.pointerType !== 'touch') reveal() }}
      onPointerCancel={(event) => { if (event.pointerType !== 'touch') reveal() }}
      onFocus={(event) => { if (event.target !== event.currentTarget) reveal() }}
      onKeyDown={(event) => {
        if (event.defaultPrevented || sheet || event.altKey || event.ctrlKey || event.metaKey) return
        reveal()
        if (event.target instanceof HTMLElement) {
          // Sliders own their arrow keys, but a volume or seek adjustment
          // should not swallow the next playback shortcut.
          if (event.target.closest('input:not([type="range"]), select, textarea') && event.key !== 'Escape') return
          if (event.target.closest('input[type="range"]') && event.key.startsWith('Arrow')) return
          if (event.target.closest('button') && event.key === ' ') return
        }
        switch (event.key.toLowerCase()) {
          case ' ': playing(); break
          case 'arrowleft': seek(state.position - 10); break
          case 'arrowright': seek(state.position + 10); break
          case 'm': mute(); break
          case 'f': if (canFullscreen) void changeWindow('fullscreen'); break
          case 'escape': if (fullscreen) void changeWindow('fullscreen'); else void close(onBack); break
          default: return
        }
        event.preventDefault()
      }}>
      <video ref={videoElement} className="player-media" aria-label={purpose === 'solo' ? 'Video' : 'Room video'}
        playsInline preload="metadata" />
      {openingArtwork && (
        <div className={`player-curtain${!presented || failed ? '' : ' is-lifted'}`} aria-hidden="true">
          {/* One picture holds the screen: the wide art when the title has it, else the
              poster over a softened copy of itself. */}
          <div className={`player-backdrop${backdrop ? '' : ' player-backdrop--fallback'}`}>
            <img src={native.artworkUrl(openingArtwork)} alt="" onError={() => setUnavailable(openingArtwork)} />
          </div>
          {!backdrop && selection.poster && (
            <div className="player-poster"><img src={native.artworkUrl(selection.poster)} alt="" /></div>
          )}
        </div>
      )}
      {!embedded && Boolean(state.cues?.length) && <Captions cues={state.cues ?? []} style={style} />}
      <PlayerChrome title={selection.title} state={state} guest={guest} hostPlaying={session.lastState?.playing}
        visible={chromeVisible || Boolean(sheet)}
        canPictureInPicture={native.window.canPictureInPicture} canFullscreen={canFullscreen}
        showAudioTrack={showAudioTrack} fullscreen={fullscreen} pictureInPicture={picture}
        showTransport={state.ready && !failure && !(guest && blocked) && !soloBlocked && (presented || !starting)}
        showSources={!guest && Boolean(selection.media)}
        onBack={() => { void close(onBack) }} onPlayToggle={playing} onSeek={seek} onMute={mute} onVolume={changeVolume}
        onFullscreen={() => { void changeWindow('fullscreen') }} onPictureInPicture={() => { void changeWindow('picture') }}
        onTracks={setSheet} onTogether={() => setSheet('together')} onSources={() => setSheet('sources')} />
      {!sheet && failure && (
        <div className="player-feedback">
          <Feedback kind="error" title="Video could not play" message={failure}
            action={{ label: interactionError ? 'Dismiss' : 'Retry video', run: interactionError ? () => setInteractionError(undefined) : retry }} />
        </div>
      )}
      {!sheet && !failure && (!state.ready || starting || (state.buffering && !visible)) && (
        <Opening key={attempt} torrent={selection.source.kind === 'torrent'} ready={state.ready}
          status={torrentStatus} roomFile={roomFile} retry={state.delayed ? retry : undefined} />
      )}
      {!sheet && guest && blocked && !error && <button className="control control--primary player-start-viewing" type="button" onClick={playing}>Start viewing</button>}
      {!sheet && soloBlocked && !failure && <button className="control control--primary player-start-viewing" type="button" onClick={playing}>Tap to play</button>}
      {!sheet && shownResult?.message && <p className="player-notice" role="status">{shownResult.message}</p>}
      {(sheet === 'audio' || sheet === 'subtitle') && (
        <TrackSheet kind={sheet} tracks={state.tracks} nativeHls={state.nativeHls} onClose={() => setSheet(undefined)}
          onSelect={(id) => controller.current?.selectTrack(sheet, id)}
          appearanceSummary={`${Math.round(style.scale * 100)}% · ${style.edge === 'none' ? 'No edge' : style.edge}`}
          onAppearance={sheet === 'subtitle' ? () => setSheet('appearance') : undefined} />
      )}
      {sheet === 'appearance' && <SubtitleAppearance style={style} onChange={setStyle} onClose={() => setSheet('subtitle')} />}
      {sheet === 'together' && (
        <TogetherPanel session={session} onClose={() => setSheet(undefined)}
          synced={guest && state.ready && session.lastState
            ? !state.buffering && Math.abs(room.targetPosition(session.lastState) - state.position) < 2 : undefined}
          onResync={() => {
            if (guest && session.lastState) follow(session.lastState, true)
            else sendSnapshot.current?.()
          }}
          onOpenRoom={() => { void close(onRoom) }}
          onAnswerRequest={(request, accepted) => { void answer(request, accepted) }} />
      )}
      {sheet === 'sources' && !guest && selection.media && (
        <Sources type={selection.media.type} id={selection.media.id} title={selection.title} repository={repository}
          onClose={() => setSheet(undefined)} onSelectSource={(source) => onSource(source, selection)} />
      )}
    </section>
  )
}

export function playerKey(title: PlayableTitle, purpose: PlaybackPurpose): string {
  return `${purpose}|${playbackSourceKey(title.source)}`
}

function Captions({ cues, style }: { cues: string[]; style: SubtitleStyle }) {
  const fontFamily = {
    default: 'Inter, sans-serif', serif: 'Georgia, serif', mono: 'monospace', rounded: 'system-ui, sans-serif',
  }[style.font]
  const edgeSize = style.edgeSize
  const shadow = {
    none: 'none',
    shadow: `0 ${edgeSize}px ${edgeSize * 2}px ${style.edgeColor}`,
    outline: `${-edgeSize}px 0 ${style.edgeColor}, ${edgeSize}px 0 ${style.edgeColor}, 0 ${edgeSize}px ${style.edgeColor}, 0 ${-edgeSize}px ${style.edgeColor}`,
    raised: `0 ${edgeSize}px ${style.edgeColor}, 0 ${edgeSize * 2}px ${edgeSize * 2}px #0009`,
  }[style.edge]
  const placement = {
    '--caption-fraction': style.position / 100,
    textAlign: style.alignment,
    fontFamily,
    fontWeight: { normal: 400, medium: 500, bold: 700 }[style.weight],
    fontSize: `calc(clamp(16px, 2.45cqh, 32px) * ${style.scale})`,
    color: style.foreground,
    textShadow: shadow,
  } as CSSProperties
  return <div className={`player-captions player-captions--${style.alignment}`} style={placement} aria-hidden="true">
    {cues.map((cue, index) => <span key={index}
      style={{ backgroundColor: `color-mix(in srgb, ${style.backgroundColor} ${style.backgroundOpacity * 100}%, transparent)` }}>{cue}</span>)}
  </div>
}

function Opening({ torrent, ready, status, roomFile, retry }: {
  torrent: boolean; ready: boolean; status?: TorrentStatus; roomFile?: PlaybackSnapshot; retry?: () => void
}) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const start = performance.now()
    const timer = window.setInterval(() => setSeconds(Math.floor((performance.now() - start) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const prefix = status?.verifiedPrefixBytes ?? 0
  const [progress, setProgress] = useState({ prefix, at: 0 })
  if (progress.prefix !== prefix) setProgress({ prefix, at: seconds })
  const showRetry = startupRetry(Boolean(retry), ready, seconds - progress.at, status?.downloadBytesPerSecond ?? 0, seconds)
  const wait = indexWait(ready, roomFile ?? status, roomFile?.engineProgress ?? status?.progress)
  const { stage, detail } = wait ?? startupStatus(torrent, ready, status)
  const line = [...detail, !wait && seconds > 0 && `${seconds} s elapsed`].filter(Boolean).join(' · ')
  return (
    <div className={`player-working${showRetry ? ' player-working--actions' : ''}${wait ? ' player-working--index' : ''}`}>
      {!wait && <span className="player-spinner player-working-spinner" aria-hidden="true" />}
      <strong role="status">{stage}</strong>
      {line && <span>{line}</span>}
      {showRetry && <button className="control" onClick={retry}>Retry video</button>}
    </div>
  )
}
