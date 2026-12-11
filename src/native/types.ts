import type { VideoController } from '../core/playback/video'
import type { TorrentEngine } from '../core/sources/torrentEngine'
import type { Preferences } from './preferences'
import type { PlaybackWindow } from './windowPlayback'
import type { RoomTransportFactory } from '../core/room/roomTransport'
import type { HttpTransport } from '../core/stremio/httpTransport'

export interface NativeAdapter {
  http: HttpTransport
  preferences: Preferences
  engine: TorrentEngine
  window: PlaybackWindow
  video(element: HTMLVideoElement): Promise<{ controller: VideoController; embedded: boolean }>
  room: RoomTransportFactory
  supportsLanRooms: boolean
  artworkUrl(url: string): string
}
