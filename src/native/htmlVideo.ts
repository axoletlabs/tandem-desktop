import type Hls from 'hls.js'
import { isHls, webFormatError } from '../core/playback/source'
import { subtitleFailure, webVtt } from '../core/playback/subtitles'
import type { SubtitleStyle } from '../core/playback/subtitles'
import { bufferedRanges, clampTime } from '../core/playback/timeline'
import { initialVideoState } from '../core/playback/video'
import type { TrackKind, VideoController, VideoLoad, VideoState, VideoSubtitle, VideoTrack } from '../core/playback/video'
import { canPlayNativeHls, preferNativeHls } from './webCapabilities'

interface BrowserAudioTrack {
  id: string
  label: string
  language: string
  enabled: boolean
}

type AudioTrackList = EventTarget & ArrayLike<BrowserAudioTrack>
type VideoFetcher = (url: string, init?: RequestInit) => Promise<Response>

export interface HtmlVideoOptions {
  fetcher?: VideoFetcher
  webPolicy?: boolean
}

const genericLoadError = 'Video could not load. Check the stream URL and try again.'
const webNetworkError = 'The video stream was interrupted. Check your connection and try again.'
const webAbortError = 'Playback stopped before the video finished loading.'
const webHeaderError = 'This stream needs custom headers that browsers cannot send. Try another source or open Tandem on Windows or Android.'
const webHlsHeaderError = 'This HLS stream needs custom headers that this browser cannot send. Try another source or open Tandem on desktop.'
const webHlsUnsupportedError = 'This HLS stream cannot play in this browser. Try another source or open Tandem on desktop.'

function mediaErrorMessage(error: MediaError | null, webPolicy: boolean): string {
  if (!webPolicy) return genericLoadError
  switch (error?.code) {
    case MediaError.MEDIA_ERR_DECODE:
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return webFormatError
    case MediaError.MEDIA_ERR_NETWORK:
      return webNetworkError
    case MediaError.MEDIA_ERR_ABORTED:
      return webAbortError
    default:
      return webFormatError
  }
}

export function createHtmlVideo(
  video: HTMLVideoElement,
  options: VideoFetcher | HtmlVideoOptions = fetch,
): VideoController {
  const fetcher: VideoFetcher = typeof options === 'function' ? options : (options.fetcher ?? fetch)
  const webPolicy = typeof options === 'function' ? false : Boolean(options.webPolicy)
  const listeners = new Set<() => void>()
  const audio = (video as HTMLVideoElement & { audioTracks?: AudioTrackList }).audioTracks
  const tracks = video.textTracks
  const mediaEvents = [
    'loadedmetadata', 'loadeddata', 'durationchange', 'canplay', 'play', 'playing', 'pause', 'timeupdate',
    'progress', 'waiting', 'stalled', 'seeking', 'seeked', 'ended', 'volumechange', 'ratechange', 'error',
  ]
  let state = initialVideoState
  let source: VideoLoad | undefined
  let hls: Hls | undefined
  let request: AbortController | undefined
  let mediaBlob: string | undefined
  let captionRequest: AbortController | undefined
  let captionBlob: string | undefined
  let captionElement: HTMLTrackElement | undefined
  let sidecar: string | undefined
  let shownTrack: TextTrack | undefined
  let selectedEmbedded: string | undefined
  // Addon subtitles by id: the ones downloading now, and the ones that could not load.
  const downloading = new Set<string>()
  const failed = new Set<string>()
  let mediaError: string | undefined
  let nativeHls = false
  let autoplayBlocked = false
  let started = false
  let framed = false
  let closed = false

  if (webPolicy) {
    video.playsInline = true
    video.setAttribute('playsinline', '')
    video.setAttribute('x-webkit-airplay', 'allow')
    video.disableRemotePlayback = false
  }

  const hasHlsAudio = () => hls !== undefined && hls.audioTracks.length > 0
  const hasHlsSubtitles = () => hls !== undefined && hls.subtitleTracks.length > 0
  const embeddedTracks = () => Array.from(tracks).filter((track) => track.kind !== 'metadata' && track !== captionElement?.track)

  function listTracks(): VideoTrack[] {
    const player = hls
    const audioTracks = player && hasHlsAudio()
      ? player.audioTracks.map((track, index): VideoTrack => ({
          id: `hls-audio:${index}`, kind: 'audio', label: track.name, language: track.lang, selected: player.audioTrack === index,
        }))
      : Array.from(audio ?? []).map((track, index): VideoTrack => ({
          id: `audio:${index}`, kind: 'audio', label: track.label || track.language || `Track ${index + 1}`,
          language: track.language, selected: track.enabled,
        }))

    const embedded = player && hasHlsSubtitles()
      ? player.subtitleTracks.map((track, index): VideoTrack => ({
          id: `hls-subtitle:${index}`, kind: 'subtitle', label: track.name, language: track.lang,
          selected: !sidecar && player.subtitleTrack === index,
        }))
      : embeddedTracks().map((track, index): VideoTrack => ({
          id: `subtitle:${index}`, kind: 'subtitle', label: track.label || track.language || `Track ${index + 1}`,
          language: track.language, selected: !sidecar && selectedEmbedded === `subtitle:${index}`,
        }))

    return [...audioTracks, ...embedded, ...(source?.subtitles ?? []).map((track): VideoTrack => ({
      ...track, id: `external:${track.id}`, kind: 'subtitle', selected: sidecar === track.id,
      ...(downloading.has(track.id) ? { loading: true } : {}),
      ...(failed.has(track.id) ? { error: subtitleFailure } : {}),
    }))]
  }

  function activeTrack(): TextTrack | undefined {
    if (sidecar) return captionElement?.track
    const player = hls
    if (player && player.subtitleTrack >= 0) {
      const current = player.subtitleTracks[player.subtitleTrack]
      return embeddedTracks().find((track) => track.label === current?.name && track.language === (current?.lang ?? ''))
        ?? embeddedTracks()[player.subtitleTrack]
    }
    const index = Number(selectedEmbedded?.split(':')[1] ?? -1)
    return embeddedTracks()[index]
  }

  function updateCueListener() {
    const track = activeTrack()
    if (shownTrack === track) return
    shownTrack?.removeEventListener('cuechange', publish)
    shownTrack = track
    shownTrack?.addEventListener('cuechange', publish)
  }

  function cueText(): string[] {
    return Array.from(shownTrack?.activeCues ?? []).flatMap((cue) => {
      if (!(cue instanceof VTTCue)) return []
      const text = cue.getCueAsHTML().textContent?.trim() || ''
      return text ? [text] : []
    })
  }

  function publish() {
    if (closed) return
    updateCueListener()
    const ready = video.readyState >= HTMLMediaElement.HAVE_METADATA
    const duration = Number.isFinite(video.duration) ? video.duration : 0
    // A resume seeks as soon as metadata lands and readyState can drop back
    // during it, so the flag only ever turns on for the life of one load.
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) framed = true
    const next: VideoState = {
      ready,
      frame: framed,
      playing: !video.paused && !video.ended,
      buffering: Boolean(source) && (!ready || (!video.paused && (video.seeking || video.readyState < 3))),
      ended: video.ended,
      position: clampTime(video.currentTime, duration),
      duration,
      buffered: bufferedRanges(Array.from({ length: video.buffered.length }, (_, index) => ({
        start: video.buffered.start(index), end: video.buffered.end(index),
      })), duration),
      volume: video.volume,
      muted: video.muted,
      tracks: listTracks(),
      cues: cueText(),
      error: mediaError,
    }
    if (nativeHls) next.nativeHls = true
    if (autoplayBlocked) next.autoplayBlocked = true
    state = next
    for (const listener of listeners) listener()
  }

  function onMediaEvent(event: Event) {
    if (event.type === 'play' || event.type === 'playing') {
      autoplayBlocked = false
    }
    if (event.type === 'error' && !mediaError && source && (video.error || webPolicy)) {
      mediaError = mediaErrorMessage(video.error, webPolicy)
    }
    if (event.type === 'loadedmetadata' && source && !started) {
      started = true
      if (source.position) video.currentTime = clampTime(source.position, video.duration)
      if (source.autoplay) {
        void video.play().catch((reason: unknown) => {
          if (webPolicy && reason instanceof DOMException && reason.name === 'NotAllowedError') {
            autoplayBlocked = true
            publish()
          }
        })
      }
    }
    publish()
  }

  function removeCaption() {
    captionElement?.remove()
    captionElement = undefined
    if (captionBlob) URL.revokeObjectURL(captionBlob)
    captionBlob = undefined
    sidecar = undefined
  }

  function clearCaption() {
    captionRequest?.abort()
    captionRequest = undefined
    removeCaption()
  }

  function reset() {
    request?.abort()
    request = undefined
    source = undefined
    hls?.destroy()
    hls = undefined
    clearCaption()
    downloading.clear()
    failed.clear()
    shownTrack?.removeEventListener('cuechange', publish)
    shownTrack = undefined
    selectedEmbedded = undefined
    video.pause()
    video.removeAttribute('src')
    for (const child of Array.from(video.querySelectorAll('source'))) child.remove()
    if (webPolicy) video.disableRemotePlayback = false
    video.load()
    if (mediaBlob) URL.revokeObjectURL(mediaBlob)
    mediaBlob = undefined
    mediaError = undefined
    nativeHls = false
    autoplayBlocked = false
    started = false
    framed = false
  }

  function setHls(next: VideoLoad, HlsClass: typeof import('hls.js').default) {
    const origin = new URL(next.url).origin
    const hasHeaders = Boolean(next.headers && Object.keys(next.headers).length > 0)
    const managedOnly = typeof window !== 'undefined' && typeof MediaSource === 'undefined' && 'ManagedMediaSource' in window
    // Safari ManagedMediaSource requires disabling remote playback when no native AirPlay source alternative is attached.
    if (webPolicy && (hasHeaders || managedOnly)) video.disableRemotePlayback = true
    const player = new HlsClass({
      ...(webPolicy ? { preferManagedMediaSource: true } : {}),
      ...(hasHeaders ? {
        xhrSetup(xhr, url) {
          if (new URL(url, next.url).origin !== origin) return
          for (const [name, value] of Object.entries(next.headers ?? {})) xhr.setRequestHeader(name, value)
        },
      } : {}),
    })
    hls = player
    player.subtitleDisplay = false
    const events = [HlsClass.Events.MANIFEST_PARSED, HlsClass.Events.AUDIO_TRACKS_UPDATED, HlsClass.Events.AUDIO_TRACK_SWITCHED,
      HlsClass.Events.SUBTITLE_TRACKS_UPDATED, HlsClass.Events.SUBTITLE_TRACK_SWITCH]
    for (const event of events) player.on(event, publish)
    player.on(HlsClass.Events.ERROR, (_event, error) => {
      if (!error.fatal) return
      if (webPolicy) {
        mediaError = error.type === HlsClass.ErrorTypes.MEDIA_ERROR
          ? webFormatError
          : error.type === HlsClass.ErrorTypes.NETWORK_ERROR
            ? 'This stream could not load in the browser. It may block browser access or be offline.'
            : webFormatError
      } else {
        mediaError = genericLoadError
      }
      publish()
    })
    player.loadSource(next.url)
    player.attachMedia(video)
  }

  async function load(next: VideoLoad) {
    if (closed) return
    reset()
    source = next
    video.poster = next.poster ?? ''
    const controller = new AbortController()
    request = controller
    const hasHeaders = Boolean(next.headers && Object.keys(next.headers).length > 0)
    publish()
    try {
      if (isHls(next.url)) {
        // Safari plays HLS natively with full AirPlay and system controls when no custom headers are required.
        if (webPolicy && !hasHeaders && preferNativeHls(video)) {
          nativeHls = true
          video.src = next.url
          publish()
          return
        }
        const { default: HlsClass } = await import('hls.js')
        if (controller.signal.aborted) return
        if (HlsClass.isSupported()) {
          setHls(next, HlsClass)
          return
        }
        if (canPlayNativeHls(video)) {
          if (hasHeaders) {
            mediaError = webHlsHeaderError
            publish()
            throw new Error(webHlsHeaderError)
          }
          nativeHls = true
          video.src = next.url
          publish()
          return
        }
        if (webPolicy) {
          mediaError = webHlsUnsupportedError
          publish()
          throw new Error(webHlsUnsupportedError)
        }
      }
      if (!hasHeaders) {
        video.src = next.url
        return
      }
      if (webPolicy) {
        mediaError = webHeaderError
        publish()
        throw new Error(webHeaderError)
      }
      const result = await fetcher(next.url, { headers: next.headers, signal: controller.signal, credentials: 'omit' })
      if (!result.ok) throw new Error(`HTTP ${result.status}`)
      const blob = await result.blob()
      if (controller.signal.aborted) return
      mediaBlob = URL.createObjectURL(blob)
      video.src = mediaBlob
    } catch (error) {
      if (!controller.signal.aborted) {
        if (!mediaError) mediaError = webPolicy ? webFormatError : genericLoadError
        publish()
        throw error
      }
    }
  }

  /**
   * Fetches a subtitle the addon offers and puts it on screen. Whatever captions
   * are showing stay until the file is in, so one that cannot load changes nothing.
   */
  async function openCaption(track: VideoSubtitle) {
    captionRequest?.abort()
    const controller = new AbortController()
    captionRequest = controller
    downloading.add(track.id)
    publish()
    try {
      const response = await fetcher(track.url, { signal: controller.signal, credentials: 'omit' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const content = webVtt(await response.text())
      // Someone picked something else while this was reading: leave them to it.
      if (!controller.signal.aborted) showCaption(track, content)
    } catch {
      if (!controller.signal.aborted) failed.add(track.id)
    } finally {
      if (captionRequest === controller) captionRequest = undefined
      downloading.delete(track.id)
    }
    publish()
  }

  /** The new file takes the place of whatever captions were on screen. */
  function showCaption(track: VideoSubtitle, content: string) {
    removeCaption()
    selectedEmbedded = undefined
    if (hls) hls.subtitleTrack = -1
    for (const embedded of embeddedTracks()) embedded.mode = 'disabled'
    captionBlob = URL.createObjectURL(new Blob([content], { type: 'text/vtt' }))
    const element = document.createElement('track')
    element.kind = 'subtitles'
    element.label = track.label
    element.srclang = track.language || 'und'
    element.src = captionBlob
    captionElement = element
    video.append(element)
    element.track.mode = 'hidden'
    sidecar = track.id
  }

  function selectTrack(kind: TrackKind, id: string | null) {
    if (kind === 'audio') {
      if (id?.startsWith('hls-audio:') && hls) hls.audioTrack = Number(id.split(':')[1])
      else for (const [index, track] of Array.from(audio ?? []).entries()) track.enabled = id === `audio:${index}`
      publish()
      return
    }
    const external = source?.subtitles?.find((track) => id === `external:${track.id}`)
    if (external) {
      // Another pick is a new decision: whatever failed before is no longer worth saying.
      failed.delete(external.id)
      void openCaption(external)
      return
    }
    failed.clear()
    clearCaption()
    selectedEmbedded = undefined
    if (hls) hls.subtitleTrack = id?.startsWith('hls-subtitle:') ? Number(id.split(':')[1]) : -1
    for (const [index, track] of embeddedTracks().entries()) {
      track.mode = id === `subtitle:${index}` ? 'hidden' : 'disabled'
    }
    if (id?.startsWith('subtitle:')) {
      selectedEmbedded = id
    }
    publish()
  }

  function setSubtitleStyle(style: SubtitleStyle) {
    video.style.setProperty('--video-caption-color', style.foreground)
    video.style.setProperty('--video-caption-background',
      `color-mix(in srgb, ${style.backgroundColor} ${style.backgroundOpacity * 100}%, transparent)`)
  }

  for (const event of mediaEvents) video.addEventListener(event, onMediaEvent)
  for (const event of ['change', 'addtrack', 'removetrack']) {
    audio?.addEventListener(event, publish)
    tracks.addEventListener(event, publish)
  }

  return {
    load,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    getState: () => state,
    play: async () => {
      await video.play()
      if (autoplayBlocked) {
        autoplayBlocked = false
        publish()
      }
    },
    pause: () => { video.pause() },
    seek(seconds) {
      if (video.readyState >= 1) video.currentTime = clampTime(seconds, video.duration)
    },
    setRate(rate) { video.playbackRate = rate },
    setVolume(volume) { video.volume = Math.min(1, Math.max(0, volume)) },
    setMuted(muted) {
      video.muted = muted
      // A second shortcut can read getState() before the queued volumechange.
      if (state.muted !== video.muted) publish()
    },
    selectTrack,
    setSubtitleStyle,
    close() {
      if (closed) return
      closed = true
      for (const event of mediaEvents) video.removeEventListener(event, onMediaEvent)
      for (const event of ['change', 'addtrack', 'removetrack']) {
        audio?.removeEventListener(event, publish)
        tracks.removeEventListener(event, publish)
      }
      reset()
      listeners.clear()
    },
  }
}
