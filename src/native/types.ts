import type { HttpTransport } from '../core/stremio/httpTransport'

export interface NativeAdapter {
  http: HttpTransport
  artworkUrl(url: string): string
}
