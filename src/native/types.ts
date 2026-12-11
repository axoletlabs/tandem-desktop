import type { RoomTransportFactory } from '../core/room/roomTransport'
import type { HttpTransport } from '../core/stremio/httpTransport'

export interface NativeAdapter {
  http: HttpTransport
  room: RoomTransportFactory
  supportsLanRooms: boolean
  artworkUrl(url: string): string
}
