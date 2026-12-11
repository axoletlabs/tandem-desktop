import type { NativeAdapter } from './types'
import { tauriRoomTransport } from './lanRoomTransport'
import { createHtmlVideo } from './htmlVideo'
import { localPreferences } from './preferences'
import { tauriTorrentEngine } from './torrentEngine'
import { desktopPlaybackWindow } from './windowPlayback'
import { fetchTransport } from './fetchTransport'

export function tauriAdapter(): NativeAdapter {
  return {
    room: tauriRoomTransport,
    supportsLanRooms: true,
    preferences: localPreferences,
    engine: tauriTorrentEngine,
    window: desktopPlaybackWindow(),
    async video(element) {
      if (/^Win/i.test(navigator.platform)) {
        const { createMpvVideo, mpvAvailable } = await import('./mpvVideo')
        if (await mpvAvailable()) return { controller: createMpvVideo(), embedded: true }
      }
      return { controller: createHtmlVideo(element), embedded: false }
    },
    artworkUrl: (url) => url,
    http: fetchTransport(async (url, init) => {
      const { fetch } = await import('@tauri-apps/plugin-http')
      const headers = new Headers(init?.headers)
      headers.set('User-Agent', 'Tandem/0.1 (Desktop)')
      return fetch(url, { ...init, headers })
    }),
  }
}
