import { addonOrigins } from '../core/stremio/defaultAddons'
import { artworkOrigins } from './artworkOrigins'
import { browserCredentials, browserLinks, browserPlaybackWindow, browserTorrentEngine } from './browserPrimitives'
import type { NativeAdapter } from './types'
import { browserRoomTransport } from './roomTransport'
import { createHtmlVideo } from './htmlVideo'
import { localPreferences } from './preferences'
import { fetchTransport } from './fetchTransport'
import { catalogCache } from './catalogCache'
import { detectWebCapabilities } from './webCapabilities'

export function browserAdapter(useProxy: boolean): NativeAdapter {
  const webCaps = detectWebCapabilities({ hostRooms: true, telemetry: false })
  return {
    // Dev browser harness runs the desktop UI & Playwright suites against Vite.
    capabilities: { ...webCaps, platform: 'desktop', torrents: true, hostRooms: true, coldStartToDiscover: false },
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
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return raw
  }
  for (const [name, origin] of Object.entries(artworkOrigins)) {
    if (url.origin === origin) return `/_artwork/${name}${url.pathname}${url.search}`
  }
  return raw
}
