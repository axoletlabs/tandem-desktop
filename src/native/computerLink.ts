import { browserFields, magnetFor } from '../core/sources/torrentEngine'
import type { TorrentEngine, TorrentHandle, TorrentRequest, TorrentStatus } from '../core/sources/torrentEngine'
import { localPreferences } from './preferences'
import type { Preferences } from './preferences'

/**
 * "Use my computer", the half every way of reaching a computer shares: a phone paired with one
 * computer and a torrent engine that asks it. The computer's own server on the Wi-Fi
 * (`computer.ts`) and the Tandem relay (`relayEngine.ts`) differ only in where the requests go,
 * so the state the screens read, and the rules for keeping a token, live here.
 *
 * The phone pairs once with a six-digit code from the computer's Settings and keeps a token.
 * Every later request carries that token, except the media request: a video element cannot
 * send headers, so the stream's address holds an unguessable id instead.
 */

export type ComputerPhase =
  | 'checking'
  | 'unpaired'
  | 'paired'
  /** The thing this phone asks does not answer. */
  | 'offline'
  /** Paired, and the relay answers, but the computer is not connected to it. */
  | 'disconnected'

export interface ComputerState {
  phase: ComputerPhase
  /** Version of the desktop app on the computer, once it answered. */
  version?: string
  /** Name the computer reports, its host name. */
  name?: string
}

export interface ComputerLink {
  getState(): ComputerState
  /** How this phone reaches its computer: its server on the Wi-Fi, or the Tandem relay. */
  readonly via: 'wi-fi' | 'relay'
  subscribe(listener: () => void): () => void
  /** Exchanges the six-digit code shown by the computer for a token kept on this phone. */
  pair(code: string): Promise<void>
  /** Ends the pairing on this phone and, when it can be reached, on the computer. */
  forget(): Promise<void>
  /** Asks whether this phone is still paired. */
  check(): Promise<void>
}

/** What a computer answers, wherever the request went to reach it. */
export interface ComputerTransport {
  /** Asks whether this phone is still paired; `online` is false when the computer is away. */
  check(): Promise<{ paired: boolean; name?: string; version?: string; online?: boolean }>
  /** Exchanges the six digits for a token. */
  pair(code: string): Promise<{ token: string; name?: string; version?: string }>
  /** Has the computer forget this phone. A failure is not worth reporting. */
  forget(): Promise<void>
  start(requested: TorrentRequest, signal?: AbortSignal): Promise<TorrentHandle>
  status(id: string): Promise<TorrentStatus>
  stop(id: string): Promise<void>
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
/** Through the relay: the relay answers, and says the computer is not connected to it. */
export const engineOfflineMessage = 'Your computer is offline.'
export const unknownPhoneMessage = 'This phone is no longer paired with the computer.'

/** A request the computer did not do what was asked for. */
export class ComputerError extends Error {
  constructor(message: string, readonly kind: 'offline' | 'unpaired' | 'rejected') {
    super(message)
    this.name = 'ComputerError'
  }
}

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>
export type Answer = { status: number; body: unknown }

/** Times a request out without `AbortSignal.any`, which Safari has only since 17.4. */
export function timedSignal(caller: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; done: () => void } {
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

export function sentenceOf(body: unknown): string | undefined {
  return typeof body === 'object' && body !== null && typeof (body as { message?: unknown }).message === 'string'
    ? (body as { message: string }).message
    : undefined
}

/**
 * One request to the computer: the token header is the caller's, the body is read while the
 * timeout still runs (one that stalls after its headers must not hang), and a request that
 * fails is either the caller giving up or nobody answering.
 */
export async function askComputer(fetcher: Fetcher, url: string, init: RequestInit, timeoutMs: number): Promise<Answer> {
  const timed = timedSignal(init.signal ?? undefined, timeoutMs)
  try {
    const response = await fetcher(url, { ...init, signal: timed.signal, credentials: 'omit' })
    const text = await response.text()
    let body: unknown
    try {
      body = text ? JSON.parse(text) : undefined
    } catch {
      body = undefined
    }
    return { status: response.status, body }
  } catch {
    if (init.signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
    throw new ComputerError(computerOfflineMessage, 'offline')
  } finally {
    timed.done()
  }
}

/** The JSON body of an answer, or the refusal in its message; a 401 means the token is no longer known. */
export function bodyOf(answer: Answer, unpaired: string): Record<string, unknown> {
  if (answer.status === 401) throw new ComputerError(unpaired, 'unpaired')
  if (answer.status < 200 || answer.status >= 300) {
    throw new ComputerError(sentenceOf(answer.body) ?? 'The computer refused the request.', 'rejected')
  }
  return typeof answer.body === 'object' && answer.body !== null ? answer.body as Record<string, unknown> : {}
}

/** A request both transports make the same way: a method, an optional JSON body, the caller's abort signal. */
export interface ComputerRequest {
  method?: 'GET' | 'POST' | 'DELETE'
  body?: string
  signal?: AbortSignal | null
  /** False for pairing, which has no token yet. */
  auth?: boolean
  timeoutMs?: number
}

export const statusTimeoutMs = 5_000
export const streamTimeoutMs = 8_000
/** Metadata can take a minute on the computer; only the caller may give up a start. */
const startTimeoutMs = 10 * 60_000

/**
 * A computer reached over HTTP: the token is a bearer header, refusals arrive as a sentence in
 * a JSON body, and a stream is started, followed and stopped under `/streams`.
 */
export function httpTransport(shape: {
  base: string
  fetcher: Fetcher
  token: () => string | undefined
  unpaired: string
  readStatus: (body: Record<string, unknown>) => { paired: boolean; name?: string; version?: string; online?: boolean }
  readPairing: (body: Record<string, unknown>) => { token: string; name?: string; version?: string }
  /** Makes the stream's address absolute: the relay sends one, the Wi-Fi server a path. */
  resolve: (url: string) => string
}): ComputerTransport {
  async function request(path: string, init: ComputerRequest = {}): Promise<Answer> {
    const headers = new Headers()
    if (init.auth !== false && shape.token()) headers.set('Authorization', `Bearer ${shape.token()}`)
    if (init.method && init.method !== 'GET') headers.set('Content-Type', 'application/json')
    return askComputer(shape.fetcher, `${shape.base}${path}`, { method: init.method, body: init.body, signal: init.signal, headers },
      init.timeoutMs ?? statusTimeoutMs)
  }

  const ask = async (path: string, init: ComputerRequest = {}): Promise<Record<string, unknown>> =>
    bodyOf(await request(path, init), shape.unpaired)

  return {
    async check() {
      return shape.readStatus(await ask('/status'))
    },
    async pair(code) {
      const paired = shape.readPairing(await ask('/pair', { auth: false, method: 'POST', body: JSON.stringify({ code, name: deviceLabel() }) }))
      if (!paired.token) throw new ComputerError('The computer did not accept the code.', 'rejected')
      return paired
    },
    async forget() {
      await request('/pair', { method: 'DELETE' })
    },
    async start(requested, signal) {
      const started = await ask('/streams', {
        method: 'POST',
        timeoutMs: startTimeoutMs,
        signal,
        body: JSON.stringify({ magnet: magnetFor(requested), fileIdx: requested.fileIdx ?? null, filename: requested.filename ?? null }),
      })
      if (typeof started.id !== 'string' || typeof started.url !== 'string') {
        throw new ComputerError('The computer did not start the stream.', 'rejected')
      }
      return {
        ...browserFields(started),
        id: started.id,
        url: shape.resolve(started.url),
        fileIdx: typeof started.fileIdx === 'number' ? started.fileIdx : requested.fileIdx ?? 0,
      }
    },
    async status(id) {
      const body = await ask(`/streams/${encodeURIComponent(id)}`, { timeoutMs: streamTimeoutMs })
      const status = body.status as TorrentStatus | undefined
      if (!status || typeof status.phase !== 'string') throw new ComputerError('The computer sent an unknown stream status.', 'rejected')
      const { indexAtEnd, browserPlayable, ...progress } = status
      return { ...progress, ...browserFields({ indexAtEnd, browserPlayable }) }
    },
    async stop(id) {
      try {
        await request(`/streams/${encodeURIComponent(id)}`, { method: 'DELETE', timeoutMs: streamTimeoutMs })
      } catch {
        // The phone is leaving this stream; nothing more can be done with the failure.
      }
    },
  }
}

export interface ComputerEngineOptions {
  storage?: Preferences
  /** The key the token is kept under. */
  tokenKey: string
  via: 'wi-fi' | 'relay'
  /**
   * True where a visitor without a token is known to be unpaired without asking. The HTTPS
   * site then makes no request for someone who never paired.
   */
  unpairedWithoutToken?: boolean
}

/** Status polls in a row that may go unanswered before the stream is declared lost. */
const missedPollsBeforeEnd = 3

function named(phase: ComputerPhase, answer: { name?: string; version?: string }): ComputerState {
  return {
    phase,
    ...(answer.name ? { name: answer.name } : {}),
    ...(answer.version ? { version: answer.version } : {}),
  }
}

/**
 * One phone talking to one computer: the pairing state the screens read and the torrent engine
 * the player uses. Both are plain objects so the adapter can hand them out once.
 */
export function createComputerEngine(
  make: (token: () => string | undefined) => ComputerTransport,
  options: ComputerEngineOptions,
): { link: ComputerLink; engine: TorrentEngine } {
  const storage: Preferences = options.storage ?? localPreferences
  // The token lives here for as long as the page does. A browser in private mode may refuse to
  // keep it, and this visit must still work.
  let token: string | undefined
  try {
    token = storage.get(options.tokenKey) ?? undefined
  } catch {
    token = undefined
  }
  let state: ComputerState = token === undefined && options.unpairedWithoutToken ? { phase: 'unpaired' } : { phase: 'checking' }
  const listeners = new Set<() => void>()
  let checking: Promise<void> | undefined
  const transport = make(() => token)

  function set(next: ComputerState) {
    if (state.phase === next.phase && state.version === next.version && state.name === next.name) return
    state = next
    for (const listener of listeners) listener()
  }

  function keep(next: string) {
    token = next
    try {
      storage.set(options.tokenKey, next)
    } catch {
      // Kept in memory all the same.
    }
  }

  function forgetToken() {
    token = undefined
    try {
      storage.remove(options.tokenKey)
    } catch {
      // Nothing left to lose.
    }
  }

  /** The computer no longer knows this phone: its token is worth nothing and is not kept. */
  async function guarded<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error) {
      if (error instanceof ComputerError && error.kind === 'unpaired') {
        forgetToken()
        set(named('unpaired', state))
      }
      throw error
    }
  }

  function check(): Promise<void> {
    if (checking) return checking
    // Where a visitor without a token is unpaired by definition, there is nothing to ask.
    if (token === undefined && options.unpairedWithoutToken) { set({ phase: 'unpaired' }); return Promise.resolve() }
    const attempt = (async () => {
      try {
        const answer = await guarded(() => transport.check())
        if (answer.paired) {
          set(named(answer.online === false ? 'disconnected' : 'paired', answer))
          return
        }
        set(named('unpaired', answer))
      } catch (error) {
        if (!(error instanceof ComputerError)) throw error
        if (error.kind !== 'unpaired') {
          set(named('offline', state))
          return
        }
        if (token === undefined && options.unpairedWithoutToken) { set({ phase: 'unpaired' }); return }
        // A token from an earlier visit is no longer known. Without one the computer still says
        // who it is.
        try {
          const answer = await transport.check()
          set(named('unpaired', answer))
        } catch {
          set(named('unpaired', state))
        }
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
    via: options.via,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async pair(code) {
      const answer = await transport.pair(pairingCodeDigits(code))
      if (!answer.token) throw new ComputerError('The computer did not accept the code.', 'rejected')
      keep(answer.token)
      set(named('paired', answer))
    },
    async forget() {
      // The computer forgets this phone too when it can be reached; either way this phone lets go.
      if (token) await transport.forget().catch(() => undefined)
      forgetToken()
      set(named('unpaired', state))
    },
    check,
  }

  async function start(requested: TorrentRequest, signal?: AbortSignal): Promise<TorrentHandle> {
    if (state.phase === 'offline') throw new Error(computerOfflineMessage)
    if (state.phase === 'disconnected') throw new Error(engineOfflineMessage)
    if (state.phase !== 'paired') throw new Error(computerUnavailableMessage)
    try {
      return await guarded(() => transport.start(requested, signal))
    } catch (error) {
      if (error instanceof ComputerError && error.kind === 'offline') noteFailure()
      throw error
    }
  }

  /** The engine reports progress 0..1; a lost stream has none. */
  const lost = (message: string): TorrentStatus => ({ phase: 'error', progress: 0, downloadBytesPerSecond: 0, peers: 0, message })
  let missed = 0

  async function status(id: string): Promise<TorrentStatus> {
    try {
      const answer = await guarded(() => transport.status(id))
      if (!answer || typeof answer.phase !== 'string') throw new ComputerError('The computer sent an unknown stream status.', 'rejected')
      missed = 0
      return answer
    } catch (error) {
      if (error instanceof ComputerError && error.kind === 'offline') {
        // The player asks once a second and would go on asking a dead computer forever without
        // a word. Give a hiccup two more seconds before the stream is declared lost.
        missed += 1
        if (missed < missedPollsBeforeEnd) {
          noteFailure()
          throw error
        }
      }
      // Anything else is final: the computer refused or ended the stream, or forgot this phone.
      // An error status makes the player say so and stop asking, where a thrown error would be
      // swallowed and polled again.
      missed = 0
      return lost(error instanceof ComputerError ? error.message : computerOfflineMessage)
    }
  }

  async function stop(id: string): Promise<void> {
    await transport.stop(id)
  }

  return { link, engine: { start, status, stop } }
}
