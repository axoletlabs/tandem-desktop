import type { DesktopUpdates } from './updates'
import type { Telemetry } from '../core/telemetry'
import type { VideoController } from '../core/playback/video'
import type { TorrentEngine } from '../core/sources/torrentEngine'
import type { Preferences } from './preferences'
import type { AccountCredentials } from '../core/stremio/accountStore'
import type { RoomTransportFactory } from '../core/room/roomTransport'
import type { HttpTransport } from '../core/stremio/httpTransport'
import type { DiskCache } from '../core/stremio/diskCache'
import type { ComputerLink, ComputerServer } from './computer'

export interface PlaybackWindow {
  canPictureInPicture: boolean
  canFullscreen?: boolean
  setFullscreen(surface: HTMLElement, enabled: boolean, video?: HTMLVideoElement | null): Promise<void>
  setPictureInPicture(enabled: boolean, video?: HTMLVideoElement | null): Promise<void>
  launchAtLogin?: {
    isEnabled: () => Promise<boolean>
    setEnabled: (enabled: boolean) => Promise<void>
  }
}

export interface Capabilities {
  platform: 'desktop' | 'web'
  /** True only in the installed Tauri shell where a cold launch resets stray hashes to Discover. */
  coldStartToDiscover?: boolean
  torrents: boolean
  lanRooms: boolean
  hostRooms: boolean
  mpv: boolean
  desktopUpdater: boolean
  telemetry: boolean
  elementFullscreen: boolean
  systemVideoFullscreen: boolean
  pictureInPicture: boolean
  airPlay: boolean
  nativeHls: boolean
  /** True when MediaSource or Safari ManagedMediaSource allows hls.js to run. */
  mse?: boolean
}

export interface ExternalLinks {
  open(url: string): Promise<void>
  subscribe?: (onOpen: (url: string) => void) => Promise<() => void>
}

export interface LanMediaLease {
  id: string
  url: string
}

export interface NativeAdapter {
  capabilities?: Capabilities
  http: HttpTransport
  preferences: Preferences
  credentials: AccountCredentials
  catalogCache: DiskCache
  links: ExternalLinks
  updater?: DesktopUpdates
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
  /** Only where a phone can pair with a computer ("Use my computer"): the computer this phone paired with. */
  computer?: ComputerLink
  /** Only in the installed desktop app: the server phones on the Wi-Fi pair with. */
  computerServer?: ComputerServer
}

/**
 * Resolves capabilities for any adapter, including partial test mocks that predate
 * the explicit `capabilities` field. `supportsLanRooms` and `window.canPictureInPicture`
 * stay authoritative because the desktop Playwright harness patches them at runtime.
 */
export function capabilitiesOf(adapter: Partial<NativeAdapter>): Capabilities {
  const base = adapter.capabilities ?? desktopFallback(adapter)
  const lanRooms = adapter.supportsLanRooms ?? base.lanRooms
  return {
    ...base,
    lanRooms,
    hostRooms: lanRooms ? true : base.hostRooms,
    pictureInPicture: adapter.window?.canPictureInPicture ?? base.pictureInPicture,
  }
}

function desktopFallback(adapter: Partial<NativeAdapter>): Capabilities {
  const desktop = Boolean(adapter.supportsLanRooms)
  return {
    platform: desktop ? 'desktop' : 'web',
    torrents: desktop,
    lanRooms: desktop,
    hostRooms: true,
    mpv: desktop,
    desktopUpdater: Boolean(adapter.updater),
    telemetry: Boolean(adapter.telemetry),
    elementFullscreen: true,
    systemVideoFullscreen: false,
    pictureInPicture: Boolean(adapter.window?.canPictureInPicture),
    airPlay: false,
    nativeHls: false,
    mse: true,
  }
}
