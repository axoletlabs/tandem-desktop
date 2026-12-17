import { addonOrigins } from '../core/stremio/defaultAddons'
import { artworkOrigins } from './artworkOrigins'
import { browserCredentials, browserLinks, createBrowserPlaybackWindow } from './browserPrimitives'
import { catalogCache } from './catalogCache'
import { fetchTransport } from './fetchTransport'
import { createHtmlVideo } from './htmlVideo'
import { localPreferences } from './preferences'
import { createRelayEngine } from './relayEngine'
import { browserRoomTransport } from './roomTransport'
import type { NativeAdapter } from './types'
import { detectWebCapabilities } from './webCapabilities'
import { createWebTelemetry } from './webTelemetry'

/**
 * Pure web adapter resolved in `--mode web` builds. Zero `@tauri-apps/*` or Rust imports.
 */
export function webAdapter(useProxy: boolean): NativeAdapter {
  const telemetryEnabled = import.meta.env.VITE_WEB_TELEMETRY === '1'
  const telemetry = telemetryEnabled ? createWebTelemetry() : undefined
  const capabilities = detectWebCapabilities({ hostRooms: false, telemetry: Boolean(telemetry) })
  // "Use my computer" away from home: a phone paired with a computer plays its torrents through
  // the Tandem relay. Someone who never paired is unpaired without a request.
  const relay = createRelayEngine({ checkAtStart: true })

  return {
    capabilities,
    computer: relay.link,
    room: browserRoomTransport,
    supportsLanRooms: false,
    preferences: localPreferences,
    credentials: browserCredentials,
    catalogCache,
    links: browserLinks,
    telemetry,
    engine: relay.engine,
    window: createBrowserPlaybackWindow({ enableWebPiP: true }),
    video: (element) => Promise.resolve({
      controller: createHtmlVideo(element, { webPolicy: true }),
      embedded: false,
    }),
    artworkUrl: useProxy ? proxyArtworkUrl : (url) => url,
    http: fetchTransport((url, init) => globalThis.fetch(url, init), useProxy ? proxyAddonUrl : undefined, { browserCors: !useProxy }),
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

export const native: NativeAdapter = webAdapter(import.meta.env.DEV)
