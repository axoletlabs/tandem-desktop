import { invoke } from '@tauri-apps/api/core'
import { version as appVersion } from '../../package.json' with { type: 'json' }
import { Telemetry } from '../core/telemetry'
export { observePlayback, observeUsage } from './telemetryObserver'

export function desktopTelemetry() {
  try {
    return new Telemetry({
      storage: window.localStorage,
      version: appVersion,
      platform: 'desktop',
      async device() {
        const { os, abi, gpu } = await invoke<{ os: string; abi: string; gpu: string | null }>('telemetry_device')
        return {
          os, abi, gpu: gpu ?? undefined, w: screen.width, h: screen.height,
          dpi: Math.round(96 * window.devicePixelRatio), l: navigator.language.split('-')[0],
        }
      },
      send: (batch) => invoke<boolean>('telemetry_send', { batch: JSON.stringify(batch) }),
    })
  } catch {
    // A profile may forbid storage. Do not invent a fresh ID on every launch.
    return undefined
  }
}
