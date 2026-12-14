import { invoke } from '@tauri-apps/api/core'
import type { AccountCredentials } from '../core/stremio/accountStore'
export { browserCredentials } from './browserPrimitives'

export const desktopCredentials: AccountCredentials = {
  read: () => invoke<string | null>('stremio_credential_read'),
  save: (authKey) => invoke('stremio_credential_save', { authKey }),
  clear: () => invoke('stremio_credential_clear'),
}
