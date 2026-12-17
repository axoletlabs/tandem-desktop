import { browserFields } from '../sources/torrentEngine'
import type { MovieRequest, PlaybackSnapshot, RequestKind } from './roomModels'

export const maxFrameChars = 512 * 1024
export const maxTrackers = 24
export type RoomFrame = Record<string, unknown>

export function decodeFrame(text: string): RoomFrame | null {
  if (!text || text.length > maxFrameChars) return null
  try {
    const value: unknown = JSON.parse(text)
    return frameObject(value)
  } catch {
    return null
  }
}

export function encodeFrame(frame: RoomFrame): string {
  return JSON.stringify(frame)
}

export function frameObject(value: unknown): RoomFrame | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as RoomFrame
}

export function frameString(frame: RoomFrame, name: string): string | undefined {
  const value = frame[name]
  return typeof value === 'string' ? value : undefined
}

export function frameNumber(frame: RoomFrame, name: string): number | undefined {
  const value = frame[name]
  const number = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined
}

export function frameInteger(frame: RoomFrame, name: string): number | undefined {
  const value = frame[name]
  if (typeof value === 'string' && !/^[+-]?\d+$/.test(value)) return undefined
  const integer = frameNumber(frame, name)
  return integer !== undefined && Number.isSafeInteger(integer) ? integer : undefined
}

export function frameBoolean(frame: RoomFrame, name: string): boolean | undefined {
  const value = frame[name]
  if (typeof value === 'boolean') return value
  const lower = typeof value === 'string' ? value.toLowerCase() : undefined
  return lower === 'true' ? true : lower === 'false' ? false : undefined
}

export function cleanName(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  return [...value.slice(0, 24)].filter((character) => character.charCodeAt(0) > 31).join('').trim() || fallback
}

export const RoomWire = {
  ping: (): RoomFrame => ({ t: 'ping' }),
  pong: (): RoomFrame => ({ t: 'pong' }),
  create: (name?: string, code?: string): RoomFrame => ({
    t: 'create',
    ...(name?.trim() ? { name } : {}),
    ...(code?.trim() ? { code: code.toUpperCase() } : {}),
  }),
  join: (code: string, name?: string): RoomFrame => ({
    t: 'join',
    code: code.toUpperCase(),
    ...(name?.trim() ? { name } : {}),
  }),
  state: (snapshot: PlaybackSnapshot): RoomFrame => ({
    t: 'state',
    infoHash: snapshot.infoHash,
    fileIdx: snapshot.fileIdx,
    title: snapshot.title,
    ...(snapshot.poster ? { poster: snapshot.poster } : {}),
    playing: snapshot.playing,
    position: snapshot.position,
    ...(snapshot.end ? { end: true } : {}),
    ...(snapshot.streamUrl ? { streamUrl: snapshot.streamUrl } : {}),
    ...(snapshot.engineUrl ? {
      engineUrl: snapshot.engineUrl,
      ...browserFields(snapshot),
      ...(snapshot.engineProgress !== undefined ? { engineProgress: snapshot.engineProgress } : {}),
    } : {}),
    ...(snapshot.trackers.length ? { trackers: snapshot.trackers.slice(0, maxTrackers) } : {}),
    ...(snapshot.filename ? { filename: snapshot.filename } : {}),
    ...(snapshot.buffering ? { buffering: true } : {}),
    ...(snapshot.seq > 0 ? { seq: snapshot.seq } : {}),
  }),
  request: (rid: string, kind: RequestKind, payload?: MovieRequest): RoomFrame => ({
    t: 'req', rid, kind,
    ...(payload ? { payload: movieFrame(payload) } : {}),
  }),
  resolve: (id: string, ok: boolean, message?: string): RoomFrame => ({
    t: 'resolve', id, ok, ...(message ? { message } : {}),
  }),
  kick: (id: string): RoomFrame => ({ t: 'kick', id }),
}

function movieFrame(movie: MovieRequest): RoomFrame {
  return {
    imdbId: movie.imdbId,
    title: movie.title,
    ...(movie.poster ? { poster: movie.poster } : {}),
    ...(movie.query ? { query: movie.query } : {}),
  }
}

export function readMovieRequest(frame: RoomFrame): MovieRequest {
  return {
    imdbId: frameString(frame, 'imdbId') ?? '',
    title: frameString(frame, 'title') ?? '',
    poster: frameString(frame, 'poster') || undefined,
    query: frameString(frame, 'query') || undefined,
  }
}

export function readSnapshot(frame: RoomFrame, fallbackAt: number): PlaybackSnapshot {
  const trackers = Array.isArray(frame.trackers) ? (frame.trackers as unknown[]) : []
  return {
    infoHash: frameString(frame, 'infoHash') ?? '',
    fileIdx: frameInteger(frame, 'fileIdx') ?? 0,
    title: frameString(frame, 'title') ?? '',
    poster: frameString(frame, 'poster') || undefined,
    playing: frameBoolean(frame, 'playing') ?? false,
    position: frameNumber(frame, 'position') ?? 0,
    at: frameInteger(frame, 'at') ?? fallbackAt,
    end: frameBoolean(frame, 'end') ?? false,
    streamUrl: frameString(frame, 'streamUrl') || undefined,
    engineUrl: frameString(frame, 'engineUrl') || undefined,
    ...browserFields(frame),
    engineProgress: frameNumber(frame, 'engineProgress'),
    trackers: trackers.flatMap((tracker) => {
      if (typeof tracker === 'string') return tracker.trim() ? [tracker] : []
      return typeof tracker === 'number' || typeof tracker === 'boolean' ? [String(tracker)] : []
    }).slice(0, maxTrackers),
    filename: frameString(frame, 'filename') || undefined,
    buffering: frameBoolean(frame, 'buffering') ?? false,
    seq: frameInteger(frame, 'seq') ?? 0,
  }
}
