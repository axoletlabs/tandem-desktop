import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { ComputerServer } from './computer'

/** The desktop app's own server for "Use my computer" (see `src-tauri/src/computer.rs`). */
export const tauriComputerServer: ComputerServer = {
  start: () => invoke('computer_start'),
  stop: () => invoke('computer_stop'),
  info: () => invoke('computer_info'),
  newCode: () => invoke('computer_new_code'),
  forgetPhones: () => invoke('computer_forget_phones'),
  shareRoom: (share) => invoke('computer_room_share', { share }),
  unshareRoom: (id) => invoke('computer_room_unshare', { id }),
  subscribe(listener) {
    let disposed = false
    let unlisten: (() => void) | undefined
    void listen('computer-changed', () => listener()).then((stop) => {
      if (disposed) stop()
      else unlisten = stop
    }).catch(() => undefined)
    return () => {
      disposed = true
      unlisten?.()
    }
  },
}
