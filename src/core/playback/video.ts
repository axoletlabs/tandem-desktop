import type { SubtitleStyle } from './subtitles'

export interface TimeRange {
  start: number
  end: number
}

export type TrackKind = 'audio' | 'subtitle'

export interface VideoTrack {
  id: string
  kind: TrackKind
  label: string
  language?: string
  selected: boolean
}

export interface VideoSubtitle {
  id: string
  url: string
  label: string
  language?: string
}

export interface VideoLoad {
  url: string
  headers?: Record<string, string>
  poster?: string
  autoplay?: boolean
  position?: number
  subtitles?: VideoSubtitle[]
}

export interface VideoState {
  ready: boolean
  /** A picture has reached the screen for this load. Stays true until the next load. */
  frame?: boolean
  playing: boolean
  buffering: boolean
  ended: boolean
  position: number
  duration: number
  buffered: TimeRange[]
  volume: number
  muted: boolean
  tracks: VideoTrack[]
  nativeHls?: boolean
  autoplayBlocked?: boolean
  delayed?: boolean
  cues?: string[]
  error?: string
}

export interface VideoController {
  load(source: VideoLoad): Promise<void>
  subscribe(listener: () => void): () => void
  getState(): VideoState
  play(): Promise<void>
  pause(): void
  seek(seconds: number): void
  setRate(rate: number): void
  setVolume(volume: number): void
  setMuted(muted: boolean): void
  selectTrack(kind: TrackKind, id: string | null): void
  setSubtitleStyle(style: SubtitleStyle): void
  close(): void
}

export const initialVideoState: VideoState = {
  ready: false,
  playing: false,
  buffering: true,
  ended: false,
  position: 0,
  duration: 0,
  buffered: [],
  volume: 1,
  muted: false,
  tracks: [],
}
