import { addonOrigins } from '../core/stremio/defaultAddons'
import { artworkOrigins } from './artworkOrigins'
import type { NativeAdapter } from './types'
import { browserRoomTransport } from './roomTransport'
import { createHtmlVideo } from './htmlVideo'
import { localPreferences } from './preferences'
import { browserTorrentEngine } from './torrentEngine'
import { browserPlaybackWindow } from './windowPlayback'
import { fetchTransport } from './fetchTransport'
import { browserCredentials } from './credentials'
import { browserLinks } from './externalLinks'
import { catalogCache } from './catalogCache'

export function browserAdapter(useProxy: boolean): NativeAdapter {
  return {
    room: browserRoomTransport,
    supportsLanRooms: false,
    preferences: localPreferences,
    credentials: browserCredentials,
    catalogCache,
    links: browserLinks,
    engine: browserTorrentEngine,
    window: browserPlaybackWindow,
    video: (element) => Promise.resolve({ controller: createHtmlVideo(element), embedded: false }),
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
