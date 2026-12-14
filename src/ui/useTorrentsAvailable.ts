import { useSyncExternalStore } from 'react'
import { native } from '../native'
import { capabilitiesOf } from '../native/types'

/**
 * Whether a torrent source can play here: through this device's own engine, or through the
 * computer this phone is paired with ("Use my computer").
 */
export function torrentsAvailable(): boolean {
  return capabilitiesOf(native).torrents || native.computer?.getState().phase === 'paired'
}

function subscribe(listener: () => void): () => void {
  return native.computer?.subscribe(listener) ?? (() => {})
}

/** `torrentsAvailable()`, re-evaluated when the pairing changes. */
export function useTorrentsAvailable(): boolean {
  return useSyncExternalStore(subscribe, torrentsAvailable, torrentsAvailable)
}

/**
 * The badge a torrent row wears when no computer can start it on a page the computer served.
 * Undefined on the HTTPS site, where nothing changed, and for rows that are not torrents.
 */
export function computerBadge(source: { url?: string | null; infoHash?: string | null } | undefined): string | undefined {
  if (!native.computer || source?.url || !source?.infoHash) return undefined
  const phase = native.computer.getState().phase
  if (phase === 'offline') return 'Computer not responding'
  // Until the computer has answered, nothing can be said about this phone.
  return phase === 'unpaired' ? 'Pair your computer' : 'Checking…'
}
