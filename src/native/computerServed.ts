import { browserCredentials, browserLinks, createBrowserPlaybackWindow } from './browserPrimitives'
import { catalogCache } from './catalogCache'
import { createComputer } from './computer'
import { fetchTransport } from './fetchTransport'
import { createHtmlVideo } from './htmlVideo'
import { localPreferences } from './preferences'
import { browserRoomTransport } from './roomTransport'
import type { NativeAdapter } from './types'
import { detectWebCapabilities } from './webCapabilities'

/**
 * The adapter for a page the desktop app served over plain HTTP ("Use my computer").
 *
 * Everything else is the web adapter: no LAN rooms, no hosting, no updater. The torrent engine
 * asks the paired computer instead of refusing, and rooms keep their HTTPS-site behaviour.
 */
export function computerServedAdapter(): NativeAdapter {
  const computer = createComputer()
  // A token from an earlier visit is only worth what the computer says about it, so ask at once.
  void computer.link.check()
  const capabilities = detectWebCapabilities({ hostRooms: false, telemetry: false })
  return {
    capabilities,
    computer: computer.link,
    room: browserRoomTransport,
    supportsLanRooms: false,
    preferences: localPreferences,
    credentials: browserCredentials,
    catalogCache,
    links: browserLinks,
    engine: computer.engine,
    window: createBrowserPlaybackWindow({ enableWebPiP: true }),
    video: (element) => Promise.resolve({
      controller: createHtmlVideo(element, { webPolicy: true }),
      embedded: false,
    }),
    artworkUrl: (url) => url,
    http: fetchTransport((url, init) => globalThis.fetch(url, init), undefined, { browserCors: true }),
  }
}
