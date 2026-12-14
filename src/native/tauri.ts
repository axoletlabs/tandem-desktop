import { desktopTelemetry } from './telemetry'
import { invoke } from '@tauri-apps/api/core'
import type { NativeAdapter } from './types'
import { tauriRoomTransport } from './lanRoomTransport'
import { createHtmlVideo } from './htmlVideo'
import { localPreferences } from './preferences'
import { tauriTorrentEngine } from './torrentEngine'
import { desktopPlaybackWindow } from './windowPlayback'
import { fetchTransport } from './fetchTransport'
import { fetchBuiltInStreams } from './addonStreams'
import { desktopCredentials } from './credentials'
import { desktopLinks } from './externalLinks'
import { catalogCache } from './catalogCache'
import { desktopUpdates } from './updates'
import { tauriComputerServer } from './computerServer'

export function tauriAdapter(): NativeAdapter {
  const telemetry = desktopTelemetry()
  return {
    computerServer: tauriComputerServer,
    capabilities: {
      platform: 'desktop',
      coldStartToDiscover: true,
      torrents: true,
      lanRooms: true,
      hostRooms: true,
      mpv: /^Win/i.test(navigator.platform),
      desktopUpdater: true,
      telemetry: Boolean(telemetry),
      elementFullscreen: true,
      systemVideoFullscreen: false,
      pictureInPicture: true,
      airPlay: false,
      nativeHls: false,
      mse: true,
    },
    room: tauriRoomTransport,
    lanMedia: {
      open: (url, host) => invoke('lan_media_open', { url, host }),
      close: (id) => invoke('lan_media_close', { id }),
    },
    supportsLanRooms: true,
    preferences: localPreferences,
    credentials: desktopCredentials,
    catalogCache,
    links: desktopLinks,
    updater: desktopUpdates,
    telemetry,
    engine: tauriTorrentEngine,
    window: desktopPlaybackWindow(),
    async video(element) {
      if (localPreferences.get('player-backend') !== 'webview' && /^Win/i.test(navigator.platform)) {
        const { createMpvVideo, mpvAvailable } = await import('./mpvVideo')
        if (await mpvAvailable()) return { controller: createMpvVideo(), embedded: true }
      }
      return { controller: createHtmlVideo(element), embedded: false }
    },
    artworkUrl: (url) => url,
    http: fetchTransport(async (url, init) => {
      if (typeof url === 'string' && /^Win/i.test(navigator.platform)) {
        const response = await fetchBuiltInStreams(url, init)
        if (response) return response
      }
      const { fetch } = await import('@tauri-apps/plugin-http')
      const headers = new Headers(init?.headers)
      headers.set('User-Agent', 'Tandem/0.1 (Desktop)')
      return fetch(url, { ...init, headers, maxRedirections: init?.redirect === 'error' ? 0 : undefined })
    }),
  }
}
