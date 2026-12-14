import { magnetFor } from '../core/sources/torrentEngine'
import type { TorrentEngine, TorrentHandle, TorrentStatus } from '../core/sources/torrentEngine'
import { localPreferences } from './preferences'
import type { Preferences } from './preferences'

/**
 * "Use my computer": a phone on the same Wi-Fi lets the Tandem desktop app start its torrents.
 *
 * The desktop app serves this same app bundle over plain HTTP from its own server, because an
 * HTTPS page may not play HTTP media (see docs/web-app.md). That server puts a JSON block with
 * the id `tandem-computer` into `index.html`; finding it is how the app knows a computer served
 * it. The phone pairs once with a six-digit code from the computer's Settings and keeps a token.
 * Every later request carries that token, except the media request, whose stream id is the
 * unguessable token the computer issued for it.
 */

export const computerApi = '/__tandem'
export const computerTokenKey = 'computer-token'
const statusTimeoutMs = 5_000
const streamTimeoutMs = 8_000

export interface ComputerBoot {
  version: string
}

export type ComputerPhase = 'checking' | 'unpaired' | 'paired' | 'offline'

export interface ComputerState {
  phase: ComputerPhase
  /** Version of the desktop app on the computer, once it answered. */
  version?: string
  /** Name the computer reports, its host name. */
  name?: string
}

export interface ComputerLink {
  getState(): ComputerState
  subscribe(listener: () => void): () => void
  /** Exchanges the six-digit code shown by the computer for a token kept on this phone. */
  pair(code: string): Promise<void>
  forget(): Promise<void>
  /** Asks the computer whether this phone is still paired. */
  check(): Promise<void>
}

export interface ComputerServerPhone {
  name: string
  /** Unix time in milliseconds. */
  pairedAt: number
}

export interface ComputerServerInfo {
  running: boolean
  /** `http://<address>:<port>/` once the server runs and knows its address. */
  url?: string
  address?: string
  port?: number
  /** Six digits while the server runs. */
  code?: string
  codeExpiresInSeconds?: number
  phones: readonly ComputerServerPhone[]
}

/** The desktop app's side: the server phones pair with. */
export interface ComputerServer {
  start(): Promise<ComputerServerInfo>
  stop(): Promise<void>
  info(): Promise<ComputerServerInfo>
  newCode(): Promise<ComputerServerInfo>
  forgetPhones(): Promise<ComputerServerInfo>
  subscribe(listener: () => void): () => void
}

/** Reads the block the desktop app's server puts into `index.html`. */
export function computerBoot(root: Pick<Document, 'getElementById'> | undefined = typeof document !== 'undefined' ? document : undefined): ComputerBoot | undefined {
  const text = root?.getElementById('tandem-computer')?.textContent
  if (!text) return undefined
  try {
    const parsed: unknown = JSON.parse(text)
    const version = typeof parsed === 'object' && parsed ? (parsed as { version?: unknown }).version : undefined
    return typeof version === 'string' ? { version } : undefined
  } catch {
    return undefined
  }
}

/** Keeps the digits of what was typed or pasted, six at most. */
export function pairingCodeDigits(input: string): string {
  return input.replace(/\D/g, '').slice(0, 6)
}

/** What the computer's "Paired phones" list calls this device. Only a model name is sent. */
export function deviceLabel(userAgent: string = globalThis.navigator?.userAgent ?? ''): string {
  const ios = /iPhone|iPad|iPod/.exec(userAgent)
  const android = /Android(?: [\d.]+)?; ([^;)]+)\)/.exec(userAgent)
  if (ios) return ios[0]
  if (android) return android[1].trim()
  if (/Macintosh/.test(userAgent)) return 'Mac'
  if (/Windows/.test(userAgent)) return 'Windows'
  if (/Linux|X11/.test(userAgent)) return 'Linux'
  return 'Phone'
}

export const computerUnavailableMessage = 'Pair this phone with your computer first. Open Settings, then Use my computer.'
export const computerOfflineMessage = 'Your computer stopped responding. Check that Tandem is open on it.'

/** A request the computer did not do what was asked for. */
export class ComputerError extends Error {
  constructor(message: string, readonly kind: 'offline' | 'unpaired' | 'rejected') {
    super(message)
    this.name = 'ComputerError'
  }
}

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>

/** Times a request out without `AbortSignal.any`, which Safari has only since 17.4. */
function timedSignal(caller: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController()
  const abort = () => controller.abort(caller?.reason)
  if (caller?.aborted) abort()
  else caller?.addEventListener('abort', abort, { once: true })
  const timer = globalThis.setTimeout(() => {
    controller.abort(new DOMException('The computer took too long to answer.', 'TimeoutError'))
  }, timeoutMs)
  return {
    signal: controller.signal,
    done: () => {
      globalThis.clearTimeout(timer)
      caller?.removeEventListener('abort', abort)
    },
  }
}

export interface ComputerOptions {
  fetcher?: Fetcher
  storage?: Preferences
  /** Origin the stream URLs are resolved against; the page's own in a browser. */
  origin?: string
}

/**
 * One phone talking to one computer: the pairing state the screens read and the torrent engine
 * the player uses. Both are plain objects so the adapter can hand them out once.
 */
export function createComputer(options: ComputerOptions = {}): { link: ComputerLink; engine: TorrentEngine } {
  const fetcher: Fetcher = options.fetcher ?? ((input, init) => globalThis.fetch(input, init))
  const storage: Preferences = options.storage ?? localPreferences
  let state: ComputerState = { phase: 'checking' }
  const listeners = new Set<() => void>()
  let checking: Promise<void> | undefined

  function set(next: ComputerState) {
    if (state.phase === next.phase && state.version === next.version && state.name === next.name) return
    state = next
    for (const listener of listeners) listener()
  }

  async function request(path: string, init: RequestInit & { auth?: boolean; timeoutMs?: number } = {}): Promise<Response> {
    const timed = timedSignal(init.signal ?? undefined, init.timeoutMs ?? statusTimeoutMs)
    const headers = new Headers(init.headers)
    const token = storage.get(computerTokenKey)
    if (init.auth !== false && token) headers.set('Authorization', `Bearer ${token}`)
    if (init.method && init.method !== 'GET') headers.set('Content-Type', 'application/json')
    let response: Response
    try {
      response = await fetcher(`${computerApi}${path}`, { ...init, headers, signal: timed.signal, credentials: 'omit' })
    } catch {
      if (init.signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
      throw new ComputerError(computerOfflineMessage, 'offline')
    } finally {
      timed.done()
    }
    if (response.status === 401) throw new ComputerError('This phone is no longer paired with the computer.', 'unpaired')
    if (!response.ok) {
      const body = await response.json().catch(() => undefined) as { message?: unknown } | undefined
      throw new ComputerError(typeof body?.message === 'string' ? body.message : 'The computer refused the request.', 'rejected')
    }
    return response
  }

  function check(): Promise<void> {
    if (checking) return checking
    const attempt = (async () => {
      try {
        const body = await (await request('/status')).json() as { version?: unknown; computer?: unknown; paired?: unknown }
        const version = typeof body.version === 'string' ? body.version : undefined
        const name = typeof body.computer === 'string' && body.computer ? body.computer : undefined
        set(body.paired === true ? { phase: 'paired', version, name } : { phase: 'unpaired', version, name })
      } catch (error) {
        if (!(error instanceof ComputerError)) throw error
        set(error.kind === 'unpaired' ? { phase: 'unpaired' } : { phase: 'offline', version: state.version, name: state.name })
      }
    })().finally(() => { checking = undefined })
    checking = attempt
    return attempt
  }

  /** A stream request failed; look once more so the screens can tell offline from paired. */
  function noteFailure() {
    void check()
  }

  const link: ComputerLink = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async pair(code) {
      const response = await request('/pair', {
        auth: false,
        method: 'POST',
        body: JSON.stringify({ code: pairingCodeDigits(code), name: deviceLabel() }),
      })
      const body = await response.json() as { token?: unknown; computer?: unknown }
      if (typeof body.token !== 'string' || !body.token) throw new ComputerError('The computer did not accept the code.', 'rejected')
      storage.set(computerTokenKey, body.token)
      set({
        phase: 'paired',
        version: computerBoot()?.version,
        name: typeof body.computer === 'string' && body.computer ? body.computer : undefined,
      })
    },
    forget() {
      storage.remove(computerTokenKey)
      set({ phase: 'unpaired', version: state.version, name: state.name })
      return Promise.resolve()
    },
    check,
  }

  async function start(requested: Parameters<TorrentEngine['start']>[0], signal?: AbortSignal): Promise<TorrentHandle> {
    if (state.phase !== 'paired') throw new Error(computerUnavailableMessage)
    let started: { id?: unknown; url?: unknown; fileIdx?: unknown }
    try {
      const response = await request('/streams', {
        method: 'POST',
        // Metadata can take a minute on the computer; only the caller may give up.
        timeoutMs: 10 * 60_000,
        signal,
        body: JSON.stringify({ magnet: magnetFor(requested), fileIdx: requested.fileIdx ?? null, filename: requested.filename ?? null }),
      })
      started = await response.json() as typeof started
    } catch (error) {
      if (error instanceof ComputerError && error.kind === 'offline') noteFailure()
      if (error instanceof ComputerError && error.kind === 'unpaired') set({ phase: 'unpaired' })
      throw error
    }
    if (typeof started.id !== 'string' || typeof started.url !== 'string') {
      throw new ComputerError('The computer did not start the stream.', 'rejected')
    }
    return {
      id: started.id,
      url: new URL(started.url, options.origin ?? globalThis.location?.origin ?? 'http://localhost/').href,
      fileIdx: typeof started.fileIdx === 'number' ? started.fileIdx : requested.fileIdx ?? 0,
    }
  }

  async function status(id: string): Promise<TorrentStatus> {
    try {
      const body = await (await request(`/streams/${encodeURIComponent(id)}`, { timeoutMs: streamTimeoutMs })).json() as { status?: TorrentStatus }
      if (!body.status || typeof body.status.phase !== 'string') throw new ComputerError('The computer sent an unknown stream status.', 'rejected')
      return body.status
    } catch (error) {
      if (error instanceof ComputerError && error.kind !== 'rejected') {
        noteFailure()
        throw error
      }
      // The computer refused or ended this stream. An error status makes the player say so and
      // stop asking, where a thrown error would be swallowed and polled again.
      const message = error instanceof ComputerError ? error.message : computerOfflineMessage
      return { phase: 'error', progress: 0, downloadBytesPerSecond: 0, peers: 0, message }
    }
  }

  async function stop(id: string): Promise<void> {
    try {
      await request(`/streams/${encodeURIComponent(id)}`, { method: 'DELETE', timeoutMs: streamTimeoutMs })
    } catch {
      // The phone is leaving this stream; nothing more can be done with the failure.
    }
  }

  return { link, engine: { start, status, stop } }
}
