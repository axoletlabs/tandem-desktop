import { addonOrigins } from '../core/stremio/defaultAddons'
import { artworkOrigins } from './artworkOrigins'
import type { NativeAdapter } from './types'
import { browserRoomTransport } from './roomTransport'
import { fetchTransport } from './fetchTransport'

export function browserAdapter(useProxy: boolean): NativeAdapter {
  return {
    room: browserRoomTransport,
    supportsLanRooms: false,
    artworkUrl: useProxy ? proxyArtworkUrl : (url) => url,
    http: fetchTransport((url, init) => globalThis.fetch(url, init), useProxy ? proxyAddonUrl : undefined),
  }
}

function proxyAddonUrl(raw: string): string {
  const url = new URL(raw)
  for (const [name, origin] of Object.entries(addonOrigins)) {
    if (url.origin === origin) return `/_addons/${name}${url.pathname}${url.search}`
  }
  return raw
}

function proxyArtworkUrl(raw: string): string {
  const url = URL.parse(raw)
  if (!url) return raw
  for (const [name, origin] of Object.entries(artworkOrigins)) {
    if (url.origin === origin) return `/_artwork/${name}${url.pathname}${url.search}`
  }
  return raw
}
