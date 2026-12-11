import { invoke } from '@tauri-apps/api/core'
import type { AccountCredentials } from '../core/stremio/accountStore'

const browserKey = 'tandem.stremio.auth-key'

export const browserCredentials: AccountCredentials = {
  read() {
    return Promise.resolve().then(() => window.localStorage.getItem(browserKey))
  },
  save(authKey) {
    return Promise.resolve().then(() => window.localStorage.setItem(browserKey, authKey))
  },
  clear() {
    return Promise.resolve().then(() => window.localStorage.removeItem(browserKey))
  },
}

export const desktopCredentials: AccountCredentials = {
  read: () => invoke<string | null>('stremio_credential_read'),
  save: (authKey) => invoke('stremio_credential_save', { authKey }),
  clear: () => invoke('stremio_credential_clear'),
}
