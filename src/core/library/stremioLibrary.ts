import { unzlibSync, zlibSync } from 'fflate'

import type { Episode, MediaType, MetaPreview } from '../models/stremio'
import { boolAt, intAt, isObject, stringAt } from '../stremio/json'
import type { JsonObject } from '../stremio/json'

/**
 * The library subset of the Android `MediaItem`: a shelf row only needs the poster card fields
 * plus the episode list used to align Stremio's watched bitfield. Everything else in a meta
 * document is deliberately dropped before it is persisted.
 */
export type MediaItem = Pick<MetaPreview, 'id' | 'type' | 'name' | 'poster'> & {
  videos: Episode[]
}

/** Builds a shelf row from a catalog preview, keeping episodes when the caller has them. */
export function mediaItemFromPreview(
  preview: Pick<MetaPreview, 'id' | 'type' | 'name' | 'poster'>,
  videos: readonly Episode[] = [],
): MediaItem {
  return {
    id: preview.id,
    type: preview.type === 'series' ? 'series' : 'movie',
    name: preview.name,
    poster: preview.poster,
    videos: [...videos],
  }
}

/** One resume point. `episode` is null for a film. */
export type ContinueItem = {
  item: MediaItem
  episode: Episode | null
  positionMs: number
  durationMs: number
  at: number
}

/** The key a watched mark and a resume point share for the same title/episode. */
export function continueKey(entry: ContinueItem): string {
  return progressKey(entry.item.id, entry.episode)
}

/** The rail fill ratio, clamped to 0..1 like the Android card. */
export function continueFraction(entry: ContinueItem): number {
  if (entry.durationMs <= 0) return 0
  return Math.min(1, Math.max(0, entry.positionMs / entry.durationMs))
}

/** "Watched" keys are per episode on a series and per film otherwise. */
export function progressKey(mediaId: string, episode: Episode | null): string {
  if (episode === null || episode.season <= 0) return `${mediaId}|movie`
  return `${mediaId}|S${episode.season}E${episode.episode}`
}

export type ContinueWatchingSnapshot = {
  rail: ContinueItem[]
  inProgressIds: Set<string>
  entriesByTitle: ReadonlyMap<string, ContinueItem>
}

/**
 * Builds the Home rail and the two lookup tables the UI needs. The newest unfinished episode of
 * a series owns the card, and dismissing that card must not reveal an older episode, so the
 * dismissed check happens after the per-title de-duplication.
 */
export function continueWatchingSnapshot(
  progress: readonly ContinueItem[],
  dismissed: ReadonlySet<string>,
  railLimit: number,
): ContinueWatchingSnapshot {
  const unfinished = progress.filter((entry) => continueFraction(entry) < 0.95)
  const seen = new Set<string>()
  const entries = [...unfinished]
    .sort((left, right) => right.at - left.at)
    .filter((entry) => {
      if (seen.has(entry.item.id)) return false
      seen.add(entry.item.id)
      return true
    })
    .filter((entry) => !dismissed.has(continueKey(entry)))
  return {
    rail: entries.slice(0, Math.max(0, railLimit)),
    inProgressIds: new Set(unfinished.map((entry) => entry.item.id)),
    entriesByTitle: new Map(entries.map((entry) => [entry.item.id, entry])),
  }
}

export type StremioLibraryState = {
  lastWatched: string | null
  timeWatched: number
  timeOffset: number
  overallTimeWatched: number
  timesWatched: number
  /** 1 for a film marked watched; series use [watched] instead. */
  flaggedWatched: number
  duration: number
  videoId: string | null
  /** Serialized watched bitfield, see [WatchedBitfield]. */
  watched: string | null
  lastVidReleased: string | null
  noNotif: boolean
}

/** One record from the Stremio `libraryItem` collection, with unknown fields ignored here. */
export type StremioLibraryItem = {
  id: string
  name: string
  type: string
  poster: string | null
  posterShape: string
  removed: boolean
  temp: boolean
  ctime: string | null
  mtime: string
  state: StremioLibraryState
  behaviorHints: JsonObject | null
}

/** A removed or temp record carries state, not a shelf entry. */
export function libraryItemInShelf(item: StremioLibraryItem): boolean {
  return !item.removed && !item.temp
}

export function emptyLibraryState(): StremioLibraryState {
  return {
    lastWatched: null,
    timeWatched: 0,
    timeOffset: 0,
    overallTimeWatched: 0,
    timesWatched: 0,
    flaggedWatched: 0,
    duration: 0,
    videoId: null,
    watched: null,
    lastVidReleased: null,
    noNotif: false,
  }
}

/** Reads the `state` object of a library record, defaulting every missing field. */
export function readLibraryState(raw: unknown): StremioLibraryState {
  if (!isObject(raw)) return emptyLibraryState()
  return {
    lastWatched: stringAt(raw, 'lastWatched'),
    timeWatched: intAt(raw, 'timeWatched') ?? 0,
    timeOffset: intAt(raw, 'timeOffset') ?? 0,
    overallTimeWatched: intAt(raw, 'overallTimeWatched') ?? 0,
    timesWatched: intAt(raw, 'timesWatched') ?? 0,
    flaggedWatched: intAt(raw, 'flaggedWatched') ?? 0,
    duration: intAt(raw, 'duration') ?? 0,
    videoId: stringAt(raw, 'video_id'),
    watched: stringAt(raw, 'watched'),
    lastVidReleased: stringAt(raw, 'last_vid_released'),
    noNotif: boolAt(raw, 'noNotif') ?? false,
  }
}

/**
 * Reads one raw `libraryItem`, ignoring unknown fields. Returns null only when there is no id,
 * because a record without an id cannot be merged or pushed.
 */
export function readLibraryRecord(raw: unknown): StremioLibraryItem | null {
  if (!isObject(raw)) return null
  const id = stringAt(raw, '_id')
  if (id === null || id.trim() === '') return null
  return {
    id,
    name: stringAt(raw, 'name') ?? '',
    type: stringAt(raw, 'type') ?? 'movie',
    poster: stringAt(raw, 'poster'),
    posterShape: stringAt(raw, 'posterShape') ?? 'poster',
    removed: boolAt(raw, 'removed') ?? false,
    temp: boolAt(raw, 'temp') ?? false,
    ctime: stringAt(raw, '_ctime'),
    mtime: stringAt(raw, '_mtime') ?? '',
    state: readLibraryState(raw.state),
    behaviorHints: isObject(raw.behaviorHints) ? raw.behaviorHints : null,
  }
}

/** The shelf row a record describes, with a blank name falling back to the id. */
export function mediaItemForRecord(record: StremioLibraryItem): MediaItem {
  return {
    id: record.id,
    name: record.name.trim() === '' ? record.id : record.name,
    type: record.type === 'series' ? 'series' : 'movie',
    poster: record.poster,
    videos: [],
  }
}

function readNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function readText(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function readMediaType(value: unknown): MediaType {
  return value === 'series' ? 'series' : 'movie'
}

/** Reads one persisted episode, tolerating fields added by an older or newer app version. */
export function readEpisode(value: unknown): Episode | null {
  if (!isObject(value)) return null
  const id = readText(value.id)
  if (id === null || id.trim() === '') return null
  const season = intAt(value, 'season') ?? 0
  const number = intAt(value, 'episode') ?? 0
  const title = readText(value.title)
  return {
    id,
    title: title !== null && title.trim() !== '' ? title : `Episode ${number}`,
    season,
    episode: number,
    overview: readText(value.overview),
    thumbnail: readText(value.thumbnail),
    released: readText(value.released),
  }
}

/** Reads one persisted shelf row from localStorage/Preferences JSON. */
export function readMediaItem(value: unknown): MediaItem | null {
  if (!isObject(value)) return null
  const id = readText(value.id)
  if (id === null || id.trim() === '') return null
  const videos = Array.isArray(value.videos)
    ? value.videos.map(readEpisode).filter((episode): episode is Episode => episode !== null)
    : []
  const name = readText(value.name)
  const poster = readText(value.poster)
  return {
    id,
    type: readMediaType(value.type),
    name: name !== null && name.trim() !== '' ? name : id,
    poster,
    videos,
  }
}

/** Reads one persisted resume point. */
export function readContinueItem(value: unknown): ContinueItem | null {
  if (!isObject(value)) return null
  const item = readMediaItem(value.item)
  if (item === null) return null
  const episode = readEpisode(value.episode)
  return {
    item,
    episode,
    positionMs: readNumber(value.positionMs),
    durationMs: readNumber(value.durationMs),
    at: readNumber(value.at),
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  }
  return btoa(binary)
}

function base64ToBytes(text: string): Uint8Array | null {
  try {
    const binary = atob(text)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return bytes
  } catch {
    return null
  }
}

function decimalInt(value: string): number | null {
  if (!/^[+-]?\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

/**
 * Stremio's watched-episode bitfield, ported from `stremio-watched-bitfield`.
 *
 * Layout: `{anchorVideoId}:{bitLength}:{base64(zlib(bits))}`. Bit `i` is LSB-first within byte
 * `i / 8`; the anchor is the last set bit, which lets another client with a longer or shorter
 * episode list shift the buffer onto its own list.
 */
export const WatchedBitfield = {
  /**
   * Encodes the watched subset of [videoIds]. The anchor is the last watched episode, or the
   * first id when nothing is watched, and the bit length stops just after that anchor.
   */
  encode(videoIds: readonly string[], watchedVideoIds: ReadonlySet<string>): string | null {
    if (videoIds.length === 0) return null
    let lastIndex = -1
    videoIds.forEach((id, index) => {
      if (watchedVideoIds.has(id)) lastIndex = index
    })
    const length = lastIndex < 0 ? 1 : lastIndex + 1
    const bytes = new Uint8Array(Math.ceil(length / 8))
    for (let index = 0; index < length; index += 1) {
      const id = videoIds[index]
      if (id === undefined || !watchedVideoIds.has(id)) continue
      bytes[Math.floor(index / 8)] |= 1 << (index % 8)
    }
    const packed = bytesToBase64(zlibSync(bytes))
    const anchor = videoIds[lastIndex < 0 ? 0 : lastIndex] ?? 'undefined'
    return `${anchor}:${length}:${packed}`
  },

  /**
   * Video ids from [videoIds] whose bit is set in [serialized]. The anchor locates its position
   * in the current list, so a bitfield written against a different episode count still lines up.
   * Returns an empty set when the anchor is unknown or the payload cannot be inflated.
   */
  decode(serialized: string | null, videoIds: readonly string[]): Set<string> {
    const watched = new Set<string>()
    if (serialized === null || serialized.trim() === '' || videoIds.length === 0) return watched
    const parts = serialized.split(':')
    if (parts.length < 3) return watched
    const packed = parts[parts.length - 1]
    const anchorLength = decimalInt(parts[parts.length - 2])
    if (anchorLength === null) return watched
    const anchorId = parts.slice(0, -2).join(':')
    const anchorIndex = videoIds.indexOf(anchorId)
    if (anchorIndex < 0) return watched
    const encoded = base64ToBytes(packed)
    if (encoded === null) return watched
    let bytes: Uint8Array
    try {
      bytes = unzlibSync(encoded)
    } catch {
      return watched
    }
    const offset = anchorLength - anchorIndex - 1
    for (let index = 0; index < videoIds.length; index += 1) {
      const previous = index + offset
      if (previous < 0 || previous >= anchorLength) continue
      const byte = bytes[Math.floor(previous / 8)]
      if (byte === undefined) continue
      if (((byte >> (previous % 8)) & 1) !== 0) watched.add(videoIds[index])
    }
    return watched
  },
}

/** `tt123:1:2` -> `tt123|S1E2`; a film id stays `tt123|movie`. */
export function watchedKeyForVideoId(mediaId: string, videoId: string | null): string {
  const parts = videoId?.split(':') ?? []
  if (parts.length < 3) return `${mediaId}|movie`
  const season = decimalInt(parts[parts.length - 2])
  const episode = decimalInt(parts[parts.length - 1])
  if (season === null || episode === null || season <= 0 || episode <= 0) return `${mediaId}|movie`
  return `${mediaId}|S${season}E${episode}`
}

/** The episode named by a Cinemeta-style video id, so a pulled resume point can reopen it. */
export function episodeForVideoId(_mediaId: string, videoId: string | null): Episode | null {
  const parts = videoId?.split(':') ?? []
  if (parts.length < 3 || videoId === null) return null
  const season = decimalInt(parts[parts.length - 2])
  const episode = decimalInt(parts[parts.length - 1])
  if (season === null || episode === null || season <= 0 || episode <= 0) return null
  return {
    id: videoId,
    title: `Episode ${episode}`,
    season,
    episode,
    overview: null,
    thumbnail: null,
    released: null,
  }
}

/** Stremio timestamps are RFC 3339; an unreadable one simply loses the recency comparison. */
export function parseInstantMillis(value: string | null): number | null {
  if (value === null || value.trim() === '') return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** The title part of a watched key, e.g. `tt123` for `tt123|S1E2`. */
export function mediaIdForWatchedKey(key: string): string {
  const separator = key.indexOf('|')
  return separator < 0 ? key : key.slice(0, separator)
}
