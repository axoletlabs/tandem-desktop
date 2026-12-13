import { invoke } from '@tauri-apps/api/core'
import { addonOrigins } from '../core/stremio/defaultAddons'

// Only the built-in provider's anonymous stream-list GETs use this connector.
// Leave configured addon URLs, credentials and proxy handling to plugin-http.
export async function fetchBuiltInStreams(url: string, init?: RequestInit): Promise<Response | null> {
  if (!url.startsWith(addonOrigins.torrentio + '/stream/') ||
      (init?.method ?? 'GET') !== 'GET' || init?.body != null ||
      (init?.credentials !== undefined && init.credentials !== 'omit')) return null
  const path = url.slice(addonOrigins.torrentio.length)
  if (!/^\/stream\/(movie|series|anime)\/[a-zA-Z0-9:_-]+\.json$/.test(path)) return null
  const headers = new Headers(init?.headers)
  if ([...headers].some(([name, value]) => name !== 'accept' || value !== 'application/json')) return null

  const signal = init?.signal
  signal?.throwIfAborted()
  const key = crypto.randomUUID()
  const cancel = () => { void invoke('cancel_stream_sources', { key }).catch(() => undefined) }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    const result = await invoke<{ status: number; body: string } | null>('stream_sources', { key, path })
    signal?.throwIfAborted()
    if (!result) return null
    return new Response(result.body || null, { status: result.status })
  } catch (error) {
    signal?.throwIfAborted()
    throw error
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
}
