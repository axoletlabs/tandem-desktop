import type { Telemetry } from '../core/telemetry'
import type { VideoController } from '../core/playback/video'
import type { TorrentEngine } from '../core/sources/torrentEngine'
import type { Preferences } from './preferences'
import type { AccountCredentials } from '../core/stremio/accountStore'
import type { PlaybackWindow } from './windowPlayback'
import type { RoomTransportFactory } from '../core/room/roomTransport'
import type { HttpTransport } from '../core/stremio/httpTransport'
import type { DiskCache } from '../core/stremio/diskCache'

export interface ExternalLinks {
  open(url: string): Promise<void>
  subscribe?: (onOpen: (url: string) => void) => Promise<() => void>
}

export interface Updates {
  check: () => Promise<string>
}

export interface LanMediaLease {
  id: string
  url: string
}

export interface NativeAdapter {
  http: HttpTransport
  preferences: Preferences
  credentials: AccountCredentials
  catalogCache: DiskCache
  links: ExternalLinks
  updater?: Updates
  telemetry?: Telemetry
  engine: TorrentEngine
  window: PlaybackWindow
  video(element: HTMLVideoElement): Promise<{ controller: VideoController; embedded: boolean }>
  room: RoomTransportFactory
  lanMedia?: {
    open(url: string, host: string): Promise<LanMediaLease>
    close(id: string): Promise<void>
  }
  supportsLanRooms: boolean
  artworkUrl(url: string): string
}
