/**
 * The Stremio account API used by the official clients, ported from the Android
 * `StremioAccountClient`. Every endpoint and body mirrors Stremio/stremio-core
 * (`src/types/api/request.rs` and `src/models/ctx/`): `login` / `loginWithToken` for the
 * session, `addonCollectionGet` and `addonCollectionSet` for the addon set, and
 * `datastoreGet` / `datastorePut` with the `libraryItem` collection for library, watched and
 * resume state. No Tandem-owned account or server exists.
 */

import type { HttpRequest, HttpResult, HttpTransport } from './httpTransport'
import { intAt, isObject, parseUrl, stringAt, textAt, type JsonObject } from './json'
import type { StremioLink, StremioLinkRead } from './stremioLink'

/**
 * A failure from the Stremio account service. The message is written for the account sheet, so
 * callers show it instead of inventing their own explanation. `code` is the API error code when
 * the service answered; null means the request never reached it.
 */
export class StremioApiError extends Error {
  readonly code: number | null

  constructor(message: string, options: { code?: number | null; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'StremioApiError'
    this.code = options.code ?? null
  }
}

/** The signed-in Stremio account. Only `authKey` is a secret; the rest is display data. */
export type StremioAccount = {
  authKey: string
  email: string
  userId: string
  /** Display name and picture the Stremio account publishes, when it has them. */
  fullname: string
  avatar?: string
  /** When this app signed in, for the account header. 0 on an older stored session. */
  signedInAt: number
}

/** The best short name to show: the account name, else the email local part, else Stremio. */
export function displayName(account: StremioAccount): string {
  const fullname = account.fullname.trim()
  if (fullname !== '') return fullname
  const localPart = account.email.split('@')[0]?.trim() ?? ''
  return localPart !== '' ? localPart : 'Stremio account'
}

/** One or two letters for the monogram when no avatar is set. */
export function initials(account: StremioAccount): string {
  const name = displayName(account)
  const words = name.split(/[ .]/).filter((word) => word !== '')
  const first = words[0]?.charAt(0).toUpperCase()
  const second = words[1]?.charAt(0).toUpperCase()
  if (first !== undefined && second !== undefined) return first + second
  if (first !== undefined) return first
  return 'S'
}

export const stremioApiUrl = 'https://api.strem.io/api/'
export const stremioLinkUrl = 'https://link.stremio.com/api/v2/'

const libraryCollection = 'libraryItem'
const writeBatch = 40
const accountTimeoutMs = 25_000
const minTokenLength = 8

/** Stremio's "Invalid or expired token": the code is real but not approved yet. */
const linkPendingCode = 101

const authKeyPattern = /"authKey"\s*:\s*"([^"]+)"/

/**
 * A credential-bearing request must go to Stremio itself. The auth key is a bearer token, so a
 * misconfigured or injected base URL must fail before the key ever reaches the transport.
 */
function assertStremioEndpoint(url: string): void {
  let host: string
  let protocol: string
  try {
    const parsed = new URL(url)
    host = parsed.hostname.toLowerCase()
    protocol = parsed.protocol
  } catch (error) {
    throw new StremioApiError('Tandem only sends your Stremio sign-in to Stremio itself.', {
      cause: error,
    })
  }
  const stremio = host === 'strem.io' || host.endsWith('.strem.io')
  if (protocol !== 'https:' || !stremio) {
    throw new StremioApiError('Tandem only sends your Stremio sign-in to Stremio itself.')
  }
}

function httpMessage(status: number): string {
  if (status >= 500 && status <= 599) return 'Stremio is having trouble. Try again in a moment.'
  if (status === 401 || status === 403) return 'Stremio refused that sign-in.'
  if (status === 429) return 'Stremio is asking to slow down. Try again in a minute.'
  return `Stremio answered with an error (${status}).`
}

function transportMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return "Couldn't reach Stremio. Check your connection and try again."
}

function apiMessage(error: JsonObject, code: number | null): string {
  const message = stringAt(error, 'message') ?? ''
  const lower = message.toLowerCase()
  if (code === 3 || lower.includes('passphrase') || lower.includes('password')) {
    return "That email and password don't match a Stremio account."
  }
  if (lower.includes('not verified') || lower.includes('verify your email')) {
    return 'Stremio needs you to verify your email before signing in.'
  }
  if (
    lower.includes('session does not exist') ||
    lower.includes('session expired') ||
    lower.includes('invalid token') ||
    lower.includes('bad token')
  ) {
    return 'That Stremio sign-in has expired. Sign in again.'
  }
  if (lower.includes('sync disabled')) return 'Sync is turned off for this Stremio account.'
  if (lower.includes('user does not exist') || lower.includes('not found')) {
    return 'That Stremio account was not found.'
  }
  if (lower.includes('rate limit') || lower.includes('too many')) {
    return 'Stremio is asking to slow down. Try again in a minute.'
  }
  if (code !== null) return `Stremio couldn't do that (error ${code}).`
  return message.trim() !== '' ? message : "Stremio couldn't do that."
}

function contentAt(object: JsonObject, key: string): string | null {
  const value = object[key]
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return null
}

function parseRoot(body: string): JsonObject {
  let parsed: unknown
  try {
    parsed = JSON.parse(body) as unknown
  } catch (error) {
    throw new StremioApiError('Stremio sent an unreadable response.', { cause: error })
  }
  if (!isObject(parsed)) throw new StremioApiError('Stremio sent an unreadable response.')
  return parsed
}

/**
 * The account half of the Stremio API. The base URLs are injectable for tests, but a key-bearing
 * POST is refused unless the URL is Stremio's own HTTPS host (see `assertStremioEndpoint`).
 */
export class StremioAccountClient {
  private readonly transport: HttpTransport
  private readonly baseUrl: string
  private readonly linkBaseUrl: string

  constructor(
    transport: HttpTransport,
    baseUrl: string = stremioApiUrl,
    linkBaseUrl: string = stremioLinkUrl,
  ) {
    this.transport = transport
    this.baseUrl = baseUrl
    this.linkBaseUrl = linkBaseUrl
  }

  async login(email: string, password: string, signal?: AbortSignal): Promise<StremioAccount> {
    const address = email.trim()
    if (address === '' || password === '') {
      throw new StremioApiError('Enter your Stremio email and password.')
    }
    return this.session(
      await this.post(
        'login',
        { type: 'Login', email: address, password, facebook: false },
        signal,
      ),
    )
  }

  async loginWithToken(raw: string, signal?: AbortSignal): Promise<StremioAccount> {
    const token = this.extractToken(raw)
    if (token === null) {
      throw new StremioApiError('Paste the whole sign-in token, or the JSON that contains it.')
    }
    return this.session(
      await this.post('loginWithToken', { type: 'LoginWithToken', token }, signal),
    )
  }

  /**
   * Asks Stremio's Link API for a password-free sign-in code, the flow the official Stremio
   * clients offer. The user approves the returned link on Stremio's own site; Tandem only polls
   * `linkRead` for the session key.
   */
  async linkCreate(signal?: AbortSignal): Promise<StremioLink> {
    const root = await this.requestJson(
      `${this.linkBaseUrl}create?type=Create`,
      'GET',
      undefined,
      signal,
    )
    const body = isObject(root['result']) ? root['result'] : root
    const error = isObject(body['error']) ? body['error'] : null
    if (error !== null) {
      const errorCode = intAt(error, 'code')
      throw new StremioApiError(apiMessage(error, errorCode), { code: errorCode })
    }
    const code = textAt(body, 'code')?.trim() ?? ''
    const link = textAt(body, 'link')?.trim() ?? ''
    const approvalUrl = parseUrl(link)
    if (code === '' || approvalUrl?.origin !== 'https://link.stremio.com' || approvalUrl.username || approvalUrl.password) {
      throw new StremioApiError("Stremio didn't send a sign-in link. Try again.")
    }
    return { code, link, qrcode: textAt(body, 'qrcode')?.trim() ?? '' }
  }

  /**
   * One read of a link sign-in. Stremio answers error 101 while nobody has approved the code
   * yet and the session key once somebody has; any other API error is final. A request that
   * never reaches Stremio is `unreachable` so the wait can retry it.
   */
  async linkRead(code: string, signal?: AbortSignal): Promise<StremioLinkRead> {
    const trimmed = code.trim()
    if (trimmed === '') {
      return { status: 'failed', message: "Stremio didn't send a sign-in code. Try again." }
    }
    let root: JsonObject
    try {
      root = await this.requestJson(
        `${this.linkBaseUrl}read?type=Read&code=${encodeURIComponent(trimmed)}`,
        'GET',
        undefined,
        signal,
      )
    } catch (error) {
      if (signal?.aborted === true) throw error
      return { status: 'unreachable', message: transportMessage(error) }
    }
    const body = isObject(root['result']) ? root['result'] : root
    const error = isObject(body['error']) ? body['error'] : null
    if (error !== null) {
      const errorCode = intAt(error, 'code')
      if (errorCode === linkPendingCode) return { status: 'pending' }
      return { status: 'failed', message: apiMessage(error, errorCode) }
    }
    const key = stringAt(body, 'authKey')
    if (key === null || key.trim() === '') {
      return { status: 'failed', message: "Stremio didn't send a session key. Try again." }
    }
    return { status: 'authKey', key }
  }

  /** Ends the session server-side. A dead session is already signed out, so failures are quiet. */
  async logout(account: StremioAccount, signal?: AbortSignal): Promise<void> {
    try {
      await this.post('logout', { type: 'Logout', authKey: account.authKey }, signal)
    } catch (error) {
      if (signal?.aborted === true) throw error
    }
  }

  /**
   * Every library record, including removed tombstones and temp items. `all=true` is what the
   * official client sends after sign-in (see `authenticate` in stremio-core's ctx model).
   */
  async libraryItems(account: StremioAccount, signal?: AbortSignal): Promise<JsonObject[]> {
    const result = await this.post(
      'datastoreGet',
      { authKey: account.authKey, collection: libraryCollection, all: true, ids: [] },
      signal,
    )
    if (!Array.isArray(result)) {
      throw new StremioApiError("Stremio sent the library in a shape Tandem can't read.")
    }
    const items: JsonObject[] = []
    for (const element of result) {
      if (!isObject(element)) continue
      const id = stringAt(element, '_id')
      if (id === null || id.trim() === '') continue
      items.push(element)
    }
    return items
  }

  /** One `datastorePut` per batch of 40 records, exactly as stremio-core does. */
  async pushLibraryItems(
    account: StremioAccount,
    items: readonly JsonObject[],
    signal?: AbortSignal,
  ): Promise<void> {
    for (let index = 0; index < items.length; index += writeBatch) {
      const changes = items.slice(index, index + writeBatch)
      await this.post(
        'datastorePut',
        { authKey: account.authKey, collection: libraryCollection, changes },
        signal,
      )
    }
  }

  /** The addon set the Stremio apps share. Descriptors are kept as raw JSON on purpose. */
  async addons(account: StremioAccount, signal?: AbortSignal): Promise<JsonObject[]> {
    const result = await this.post(
      'addonCollectionGet',
      { type: 'AddonCollectionGet', authKey: account.authKey, update: true },
      signal,
    )
    if (!isObject(result)) {
      throw new StremioApiError("Stremio sent the addon list in a shape Tandem can't read.")
    }
    const list = Array.isArray(result['addons']) ? result['addons'] : []
    return list.filter((element): element is JsonObject => isObject(element))
  }

  async setAddons(
    account: StremioAccount,
    addons: readonly JsonObject[],
    signal?: AbortSignal,
  ): Promise<void> {
    await this.post(
      'addonCollectionSet',
      { type: 'AddonCollectionSet', authKey: account.authKey, addons },
      signal,
    )
  }

  /**
   * A bare auth key, a quoted key, or the JSON blob Stremio's web session export contains.
   * Returns null when no plausible key is present so the sheet can explain the paste.
   */
  extractToken(raw: string): string | null {
    const trimmed = raw.trim().replace(/^"+/, '').replace(/"+$/, '').trim()
    if (trimmed === '') return null
    if (trimmed.startsWith('{')) {
      let parsed: JsonObject | null = null
      try {
        const value = JSON.parse(trimmed) as unknown
        parsed = isObject(value) ? value : null
      } catch {
        parsed = null
      }
      const direct = parsed === null
        ? null
        : contentAt(parsed, 'authKey') ?? contentAt(parsed, 'token')
      const token = direct?.trim() ?? ''
      return token.length >= minTokenLength ? token : null
    }
    const match = authKeyPattern.exec(trimmed)?.[1]?.trim()
    const candidate = match ?? trimmed
    return candidate.length >= minTokenLength && !candidate.includes(' ') ? candidate : null
  }

  private session(result: unknown): StremioAccount {
    if (!isObject(result)) {
      throw new StremioApiError("Stremio sent the sign-in in a shape Tandem can't read.")
    }
    const key = stringAt(result, 'authKey')
    if (key === null || key.trim() === '') {
      throw new StremioApiError('Stremio signed in without a session key. Try again.')
    }
    const user = isObject(result['user']) ? result['user'] : {}
    const avatar = stringAt(user, 'avatar')
    return {
      authKey: key,
      email: stringAt(user, 'email') ?? '',
      userId: stringAt(user, '_id') ?? '',
      fullname: stringAt(user, 'fullname') ?? '',
      ...(avatar !== null && avatar.startsWith('http') ? { avatar } : {}),
      signedInAt: Date.now(),
    }
  }

  /** GETs a Stremio endpoint and parses the envelope. */
  private async requestJson(
    url: string,
    method: 'GET' | 'POST',
    body: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<JsonObject> {
    return parseRoot(await this.send(url, method, body, signal))
  }

  /** POSTs a request and unwraps `result`, translating Stremio's `error` envelope into copy. */
  private async post(path: string, body: JsonObject, signal?: AbortSignal): Promise<unknown> {
    const url = `${this.baseUrl}${path}`
    assertStremioEndpoint(url)
    const root = await this.requestJson(url, 'POST', JSON.stringify(body), signal)
    const error = isObject(root['error']) ? root['error'] : null
    if (error !== null) {
      const code = intAt(error, 'code')
      throw new StremioApiError(apiMessage(error, code), { code })
    }
    if (!('result' in root)) {
      throw new StremioApiError('Stremio sent an empty response.')
    }
    return root['result']
  }

  private async send(
    url: string,
    method: 'GET' | 'POST',
    body: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    const request: HttpRequest = {
      url,
      method,
      timeoutMs: accountTimeoutMs,
      // A credential POST must not be replayed against a redirect target.
      ...(method === 'POST'
        ? { redirect: 'error', body, headers: { 'Content-Type': 'application/json' } }
        : {}),
    }
    let response: HttpResult
    try {
      response = await this.transport.execute(request, signal)
    } catch (error) {
      if (signal?.aborted === true) throw error
      throw new StremioApiError(transportMessage(error), { cause: error })
    }
    if (response.status < 200 || response.status >= 300) {
      throw new StremioApiError(httpMessage(response.status), { code: response.status })
    }
    return response.body
  }
}
