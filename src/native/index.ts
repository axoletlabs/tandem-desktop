import { isTauri } from '@tauri-apps/api/core'
import { browserAdapter } from './browser'
import { tauriAdapter } from './tauri'
import type { NativeAdapter } from './types'

export const native: NativeAdapter = isTauri() ? tauriAdapter() : browserAdapter(import.meta.env.DEV)
