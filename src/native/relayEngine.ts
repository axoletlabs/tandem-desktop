import type { TorrentEngine } from '../core/sources/torrentEngine'
import type { Preferences } from './preferences'
import { createComputerEngine, httpTransport, unknownPhoneMessage } from './computerLink'
import type { ComputerLink, Fetcher } from './computerLink'

/**
 * "Use my computer" away from home: the Tandem desktop app is an engine on the relay, and this
 * phone plays its torrents from the HTTPS site. The contract is the one of `computerLink.ts`;
 * only the address changes. The relay is `https://tandem.axolet.com/engine` (the same origin as
 * the page), with the API of `backend/server.mjs` in axoletlabs/tandem:
 *
 * - `POST /pair { code, name }` answers `{ token, engine: { name } }`; the token is kept under
 *   `relay-engine-token` and travels as a bearer header.
 * - `GET /status` says whether this phone is paired and whether the computer is connected.
 * - `POST /streams { magnet, fileIdx, filename }` has the computer start the torrent and answers
 *   `{ id, url, size, mime }`; the url is the relay's media route, which reads the file from the
 *   computer chunk by chunk. A video element cannot send headers, so the url carries a
 *   capability token instead.
 * - `GET|DELETE /streams/{id}` follow and stop the stream, once a second while the player is open.
 *
 * The address can be replaced only at build time, for the browser suite (`VITE_ENGINE_URL`).
 */

/** The relay's engine API. The page and the relay share the site's origin. */
export const defaultEngineUrl = 'https://tandem.axolet.com/engine'
export const relayTokenKey = 'relay-engine-token'

export interface RelayOptions {
  /** The engine API's base. `VITE_ENGINE_URL` at build time, then the relay's address. */
  url?: string
  fetcher?: Fetcher
  storage?: Preferences
  /** Asks at once about a token kept from an earlier visit. Someone without one is not asked about. */
  checkAtStart?: boolean
}

const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)

/** A phone talking to its computer through the relay. */
export function createRelayEngine(options: RelayOptions = {}): { link: ComputerLink; engine: TorrentEngine } {
  const built: unknown = import.meta.env.VITE_ENGINE_URL
  const base = (options.url ?? (typeof built === 'string' && built ? built : defaultEngineUrl)).replace(/\/+$/, '')
  const fetcher: Fetcher = options.fetcher ?? ((input, init) => globalThis.fetch(input, init))
  const computer = createComputerEngine((token) => httpTransport({
    base,
    fetcher,
    token,
    unpaired: unknownPhoneMessage,
    readStatus: (body) => {
      const engine = body.engine as { name?: unknown; online?: unknown } | null | undefined
      return {
        paired: body.paired === true,
        name: textOf(engine?.name),
        // Paired, and the relay answers, but the computer is not connected to it.
        online: engine?.online !== false,
      }
    },
    readPairing: (body) => {
      const engine = body.engine as { name?: unknown } | null | undefined
      return { token: textOf(body.token) ?? '', name: textOf(engine?.name) }
    },
    // The relay sends the whole address; a relative one is answered against its base.
    resolve: (url) => new URL(url, base).href,
  }), { storage: options.storage, tokenKey: relayTokenKey, via: 'relay', unpairedWithoutToken: true })
  if (options.checkAtStart && computer.link.getState().phase === 'checking') void computer.link.check()
  return computer
}
