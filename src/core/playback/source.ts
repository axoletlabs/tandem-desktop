import type { Episode, StreamSource, SubtitleOption } from '../models/stremio'
import type { MediaItem } from '../library/stremioLibrary'
import type { PlaybackSnapshot, RoomSession } from '../room/roomModels'
import type { TorrentRequest } from '../sources/torrentEngine'
import { isObject } from '../stremio/json'
import type { VideoSubtitle } from './video'

export const webFormatError = "This file's format can't play in a browser. Try another source or open Tandem on desktop."

export type PlaybackSource =
  | { kind: 'direct'; url: string; headers?: Record<string, string> }
  | { kind: 'torrent'; request: TorrentRequest }

export interface PlayableTitle {
  source: PlaybackSource
  title: string
  poster?: string
  /** The title's wide art, shown darkened behind the poster while a stream opens. */
  background?: string
  media?: { type: 'movie' | 'series'; id: string }
  episode?: { season: number; episode: number }
  library?: { item: MediaItem; episode: Episode | null }
  resumeAt?: number
  subtitles?: VideoSubtitle[]
}

function parseHttpUrl(raw: string): URL | undefined {
  try {
    return new URL(raw)
  } catch {
    return undefined
  }
}

export function mediaUrl(raw?: string | null): string | undefined {
  if (!raw) return
  const url = parseHttpUrl(raw.trim())
  if (url && (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url.href
}

function requestHeaders(hints: StreamSource['behaviorHints']): Record<string, string> | undefined {
  const proxy = hints?.proxyHeaders
  if (!isObject(proxy) || !isObject(proxy.request)) return
  const headers = Object.entries(proxy.request).filter((entry): entry is [string, string] => {
    const [name, value] = entry
    return /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) && typeof value === 'string' && !/[\r\n\0]/.test(value)
  })
  return headers.length > 0 ? Object.fromEntries(headers) : undefined
}

export function sourceForStream(stream: StreamSource, episode?: PlayableTitle['episode']): PlaybackSource | undefined {
  const url = mediaUrl(stream.url)
  if (url) return { kind: 'direct', url, headers: requestHeaders(stream.behaviorHints) }
  const infoHash = stream.infoHash?.trim()
  if (!infoHash || !/^[0-9a-f]{40}$/i.test(infoHash)) return
  return {
    kind: 'torrent',
    request: {
      infoHash,
      fileIdx: stream.fileIdx ?? undefined,
      filename: typeof stream.behaviorHints?.filename === 'string' ? stream.behaviorHints.filename : undefined,
      trackers: stream.sources,
      episode,
    },
  }
}

/**
 * What a guest plays for the host's state. `viaEngine` is for a guest that cannot play a
 * torrent itself: it then reads the stream the host's computer keeps on the relay, when there
 * is one, instead of refusing the torrent.
 */
export function sourceForRoom(snapshot: PlaybackSnapshot, session: RoomSession, viaEngine = false): PlaybackSource | undefined {
  if (snapshot.end) return
  const direct = mediaUrl(snapshot.streamUrl)
  if (direct && (direct.startsWith('https:') || session.local)) {
    const url = new URL(direct)
    if (url.protocol === 'http:' && session.local && session.hostAddress) url.hostname = session.hostAddress
    return { kind: 'direct', url: url.href }
  }
  const engine = mediaUrl(snapshot.engineUrl)
  if (viaEngine && engine && engine.startsWith('https:')) return { kind: 'direct', url: engine }
  if (!/^[0-9a-f]{40}$/i.test(snapshot.infoHash)) return
  return {
    kind: 'torrent',
    request: { infoHash: snapshot.infoHash, fileIdx: snapshot.fileIdx, filename: snapshot.filename, trackers: snapshot.trackers },
  }
}

export function videoSubtitles(options: readonly SubtitleOption[]): VideoSubtitle[] {
  const languages = new Intl.DisplayNames(['en'], { type: 'language' })
  return options.map((track) => {
    let label = track.lang || 'Subtitles'
    try { label = languages.of(track.lang) ?? label } catch { /* The addon can supply a display name. */ }
    if (track.addon) label = `${label} · ${track.addon}`
    return { id: track.id, label, url: track.url, language: track.lang }
  })
}

export function playbackSourceKey(source: PlaybackSource): string {
  return source.kind === 'direct' ? source.url : `${source.request.infoHash}/${source.request.fileIdx ?? -1}`
}

export function isHls(url: string): boolean {
  const parsed = parseHttpUrl(url)
  return parsed?.pathname.toLowerCase().endsWith('.m3u8') === true || parsed?.searchParams.get('type') === 'hls'
}

export function roomStreamError(url: string, local: boolean): string | undefined {
  if (url.startsWith('https:')) return
  if (!local) return 'Relay rooms need an HTTPS stream.'
  if (isHls(url)) return 'Use an HTTPS URL to share an HLS playlist.'
}

export interface WebPlaybackPolicy {
  torrents: boolean
  /** True when the browser can attach custom headers to HLS requests (hls.js). */
  allowHeaderHls?: boolean
}

export function webPlaybackError(source: PlaybackSource, policy: WebPlaybackPolicy): string | undefined {
  if (source.kind === 'torrent') {
    return policy.torrents ? undefined : 'Torrent streams play in Tandem for Windows or Android.'
  }
  if (source.headers && Object.keys(source.headers).length > 0) {
    if (!isHls(source.url)) {
      return 'This stream needs custom headers that browsers cannot send. Try another source or open Tandem on Windows or Android.'
    }
    if (!policy.allowHeaderHls) {
      return 'This HLS stream needs custom headers that this browser cannot send. Try another source or open Tandem on desktop.'
    }
  }
  return undefined
}

export function webStreamUnavailableReason(stream: StreamSource, policy: WebPlaybackPolicy): string | undefined {
  const source = sourceForStream(stream)
  if (!source) return 'This source has no playable stream.'
  return webPlaybackError(source, policy)
}
