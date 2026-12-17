import type { BrowserFile, TorrentEngine } from '../core/sources/torrentEngine'
import type { Preferences } from './preferences'
import { createComputerEngine, httpTransport, unknownPhoneMessage } from './computerLink'
import type { ComputerLink, Fetcher } from './computerLink'

export {
  computerUnavailableMessage, computerOfflineMessage, engineOfflineMessage, unknownPhoneMessage,
  ComputerError, deviceLabel, pairingCodeDigits,
} from './computerLink'
export type { ComputerLink, ComputerPhase, ComputerState } from './computerLink'

/**
 * "Use my computer" on the Wi-Fi: a phone on the same network lets the Tandem desktop app start
 * its torrents.
 *
 * The desktop app serves this same app bundle over plain HTTP from its own server, because an
 * HTTPS page may not play HTTP media (see docs/web-app.md). That server puts a JSON block with
 * the id `tandem-computer` into `index.html`; finding it is how the app knows a computer served
 * it. The phone pairs once with a six-digit code from the computer's Settings and keeps a token
 * under `computer-token`; every later request carries that token to `/__tandem`. The pairing
 * state and the engine are the shared ones of `computerLink.ts`.
 */

export const computerApi = '/__tandem'
export const computerTokenKey = 'computer-token'

export interface ComputerBoot {
  version: string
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
  /** True while the computer is connected to the Tandem relay, for phones away from home. */
  relayConnected?: boolean
  phones: readonly ComputerServerPhone[]
}

/** What a host asks its computer to open for the guests of its room. */
export interface RoomShare {
  /** The room's code, as the relay knows it. */
  room: string
  magnet: string
  fileIdx: number | null
  filename: string | null
}

/** The stream the relay made of it, for the guests to read. */
export interface SharedRoom extends BrowserFile {
  id: string
  url: string
  size: number
  mime: string
}

/** The desktop app's side: the server phones pair with. */
export interface ComputerServer {
  start(): Promise<ComputerServerInfo>
  stop(): Promise<void>
  info(): Promise<ComputerServerInfo>
  newCode(): Promise<ComputerServerInfo>
  forgetPhones(): Promise<ComputerServerInfo>
  subscribe(listener: () => void): () => void
  /**
   * "Watch together" hosted here, for guests who cannot play a torrent: the room's file is
   * opened on the relay. It needs the relay link, which is up while "Use my computer" is on.
   */
  shareRoom?(share: RoomShare): Promise<SharedRoom>
  unshareRoom?(id: string): Promise<void>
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

export interface ComputerOptions {
  fetcher?: Fetcher
  storage?: Preferences
  /** Origin the stream URLs are resolved against; the page's own in a browser. */
  origin?: string
}

const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)

/** A phone talking to the desktop app's own server, the page of which it is a guest. */
export function createComputer(options: ComputerOptions = {}): { link: ComputerLink; engine: TorrentEngine } {
  const fetcher: Fetcher = options.fetcher ?? ((input, init) => globalThis.fetch(input, init))
  return createComputerEngine((token) => httpTransport({
    base: computerApi,
    fetcher,
    token,
    unpaired: unknownPhoneMessage,
    readStatus: (body) => ({ paired: body.paired === true, version: textOf(body.version), name: textOf(body.computer) }),
    readPairing: (body) => ({ token: textOf(body.token) ?? '', name: textOf(body.computer), version: computerBoot()?.version }),
    // Relative, so the phone reads from the very address it opened the page on.
    resolve: (url) => new URL(url, options.origin ?? globalThis.location?.origin ?? 'http://localhost/').href,
  }), { storage: options.storage, tokenKey: computerTokenKey, via: 'wi-fi' })
}
