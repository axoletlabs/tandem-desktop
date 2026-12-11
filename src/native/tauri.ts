import type { NativeAdapter } from './types'
import { tauriRoomTransport } from './lanRoomTransport'
import { fetchTransport } from './fetchTransport'

export function tauriAdapter(): NativeAdapter {
  return {
    room: tauriRoomTransport,
    supportsLanRooms: true,
    artworkUrl: (url) => url,
    http: fetchTransport(async (url, init) => {
      const { fetch } = await import('@tauri-apps/plugin-http')
      const headers = new Headers(init?.headers)
      headers.set('User-Agent', 'Tandem/0.1 (Desktop)')
      return fetch(url, { ...init, headers })
    }),
  }
}
