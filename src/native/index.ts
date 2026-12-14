import { isTauri } from '@tauri-apps/api/core'
import { browserAdapter } from './browser'
import { computerBoot } from './computer'
import { computerServedAdapter } from './computerServed'
import { tauriAdapter } from './tauri'
import type { NativeAdapter } from './types'

function selectAdapter(): NativeAdapter {
  if (isTauri()) return tauriAdapter()
  // The desktop app serves this bundle to phones over HTTP; its server marks the page first.
  if (computerBoot()) return computerServedAdapter()
  return browserAdapter(import.meta.env.DEV)
}

export const native: NativeAdapter = selectAdapter()
