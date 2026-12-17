import type { BrowserFile } from '../sources/torrentEngine'

export const lanRoomPort = 8987
export const guestRequestTimeoutMs = 30_000

export type RoomRole = 'host' | 'guest'
export type RoomPhase = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'ended' | 'error'
export type RequestKind = 'play' | 'pause' | 'movie'

export interface JoinTarget {
  code: string
  host?: string
  port: number
}

export interface Participant {
  id: string
  name: string
  joinedAt: number
  connected: boolean
  self: boolean
}

export interface MovieRequest {
  imdbId: string
  title: string
  poster?: string
  query?: string
}

export interface GuestRequest {
  id: string
  kind: RequestKind
  payload?: MovieRequest
  at: number
  name: string
  receivedAt: number
}

export function requestIsExpired(request: GuestRequest, now: number): boolean {
  return now - request.receivedAt >= guestRequestTimeoutMs
}

export interface RequestResult {
  rid?: string
  ok: boolean
  kind: RequestKind
  message?: string
  reason?: string
}

export interface PlaybackSnapshot extends BrowserFile {
  infoHash: string
  fileIdx: number
  title: string
  poster?: string
  playing: boolean
  position: number
  at: number
  end: boolean
  streamUrl?: string
  /** Through the Tandem relay only: the host's computer's stream for guests who cannot play a
   * torrent themselves. Guests who can, Android included, keep to the torrent. */
  engineUrl?: string
  engineProgress?: number
  trackers: string[]
  filename?: string
  buffering: boolean
  seq: number
}

export interface RoomSession {
  role?: RoomRole
  phase: RoomPhase
  code: string
  local: boolean
  hostAddress?: string
  port: number
  participants: Participant[]
  requests: GuestRequest[]
  lastState?: PlaybackSnapshot
  lastResult?: RequestResult
  pendingRequest?: RequestKind
  pendingSince: number
  message?: string
  reason?: string
}
