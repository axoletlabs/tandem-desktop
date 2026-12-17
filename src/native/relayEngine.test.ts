import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  computerOfflineMessage, computerUnavailableMessage, deviceLabel, engineOfflineMessage, unknownPhoneMessage,
} from './computerLink'
import { createRelayEngine, relayTokenKey } from './relayEngine'
import type { Preferences } from './preferences'
import type { TorrentRequest } from '../core/sources/torrentEngine'

const infoHash = 'a'.repeat(40)
const request: TorrentRequest = { infoHash, fileIdx: 2, filename: 'Movie.2024.mkv', trackers: ['udp://tracker.example:1337/announce'] }
const storedToken = 't'.repeat(64)
const refusal = 'The torrent took too long to find peers. Try another source.'
const wrongCodeMessage = 'That code is wrong or has expired.'
const streamEndedMessage = 'The stream ended. Play the source again.'
const computerName = 'DESKTOP-7'
const media = Buffer.from(Array.from({ length: 64 }, (_, index) => index))

interface RelayCall {
  method: string
  path: string
  authorization?: string
  contentType?: string
  body?: unknown
}

interface RelayStream {
  magnet: string
  fileIdx: number | null
  filename: string | null
  url: string
  polls: number
}

interface FakeRelay {
  /** `http://127.0.0.1:<port>`, the server's own origin. */
  origin: string
  /** `http://127.0.0.1:<port>/engine`, the engine API's base. */
  base: string
  code: string
  calls: RelayCall[]
  /** Tokens the relay accepts, in a set so tests can revoke one or all of them. */
  phones: Set<string>
  streams: Map<string, RelayStream>
  stopped: string[]
  engineOnline: boolean
  startRefusal: { status: number; message: string } | null
  /** When set, a start answers with this file index instead of the one requested. */
  startFileIdx: number | null
  browser: Record<string, unknown>
  reset: () => void
  close: () => Promise<void>
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    return undefined
  }
}

function rangeOf(header: string | undefined, size: number): { start: number; end: number } | 'invalid' | 'none' {
  if (!header) return 'none'
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || (!match[1] && !match[2])) return 'invalid'
  if (!match[1]) {
    const suffix = Number(match[2])
    if (suffix <= 0) return 'invalid'
    return { start: Math.max(size - suffix, 0), end: size - 1 }
  }
  const start = Number(match[1])
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  if (start >= size || start > end) return 'invalid'
  return { start, end }
}

/** A real HTTP stand-in for the Tandem relay's engine API, on loopback. */
async function startRelay(): Promise<FakeRelay> {
  const relay: FakeRelay = {
    origin: '',
    base: '',
    code: '123456',
    calls: [],
    phones: new Set(),
    streams: new Map(),
    stopped: [],
    engineOnline: true,
    startRefusal: null,
    startFileIdx: null,
    browser: {},
    reset: () => {},
    close: async () => {},
  }

  const server: Server = createServer((incoming, outgoing) => {
    void answer(incoming, outgoing)
  })

  async function answer(incoming: IncomingMessage, outgoing: ServerResponse) {
    const url = new URL(incoming.url ?? '/', 'http://127.0.0.1')
    const method = incoming.method ?? 'GET'
    const body = method === 'POST' ? await readJson(incoming) : undefined
    const call: RelayCall = {
      method,
      path: url.pathname,
      ...(incoming.headers.authorization ? { authorization: incoming.headers.authorization } : {}),
      ...(incoming.headers['content-type'] ? { contentType: incoming.headers['content-type'] } : {}),
      ...(body !== undefined ? { body } : {}),
    }
    relay.calls.push(call)

    const origin = incoming.headers.origin ?? '*'
    const cors = { 'Access-Control-Allow-Origin': origin }
    const sendJson = (status: number, value: unknown) => {
      const text = JSON.stringify(value)
      outgoing.writeHead(status, {
        ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text),
      })
      outgoing.end(text)
    }
    const sendEmpty = (status: number, extra: Record<string, string> = {}) => {
      outgoing.writeHead(status, { ...cors, ...extra })
      outgoing.end()
    }

    if (method === 'OPTIONS') {
      sendEmpty(204, {
        'Access-Control-Allow-Methods': 'GET, POST, DELETE',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      })
      return
    }

    const bearer = /^Bearer (.+)$/.exec(incoming.headers.authorization ?? '')?.[1]
    const authorized = bearer !== undefined && relay.phones.has(bearer)
    const refuseUnknown = () => sendJson(401, { message: unknownPhoneMessage })
    const record = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}

    if (url.pathname === '/engine/pair' && method === 'POST') {
      if (record.code !== relay.code) return sendJson(400, { message: wrongCodeMessage })
      const issued = randomBytes(16).toString('hex')
      relay.phones.add(issued)
      return sendJson(200, { token: issued, engine: { name: computerName } })
    }
    if (url.pathname === '/engine/pair' && method === 'DELETE') {
      if (!authorized || bearer === undefined) return refuseUnknown()
      relay.phones.delete(bearer)
      return sendEmpty(204)
    }
    if (url.pathname === '/engine/status' && method === 'GET') {
      if (bearer === undefined) return sendJson(200, { paired: false, engine: null })
      if (!authorized) return refuseUnknown()
      return sendJson(200, { paired: true, engine: { name: computerName, online: relay.engineOnline } })
    }
    if (url.pathname === '/engine/streams' && method === 'POST') {
      if (!authorized) return refuseUnknown()
      if (!relay.engineOnline) return sendJson(503, { message: engineOfflineMessage })
      if (relay.startRefusal) return sendJson(relay.startRefusal.status, { message: relay.startRefusal.message })
      const magnet = record.magnet
      if (typeof magnet !== 'string' || !magnet) return sendJson(400, { message: 'That source has an invalid info hash.' })
      const id = randomBytes(16).toString('hex')
      const streamUrl = `${relay.base}/${id}/media`
      relay.streams.set(id, {
        magnet,
        fileIdx: typeof record.fileIdx === 'number' ? record.fileIdx : null,
        filename: typeof record.filename === 'string' ? record.filename : null,
        url: streamUrl,
        polls: 0,
      })
      const fileIdx = relay.startFileIdx ?? (typeof record.fileIdx === 'number' ? record.fileIdx : 0)
      return sendJson(201, { id, url: streamUrl, size: media.length, mime: 'video/mp4', fileIdx, ...relay.browser })
    }

    const streamMatch = /^\/engine\/streams\/([^/]+)$/.exec(url.pathname)
    if (streamMatch) {
      if (!authorized) return refuseUnknown()
      const id = streamMatch[1]
      if (method === 'GET') {
        if (!relay.engineOnline) return sendJson(410, { message: engineOfflineMessage })
        const stream = relay.streams.get(id)
        if (!stream) return sendJson(404, { message: streamEndedMessage })
        stream.polls += 1
        return sendJson(200, {
          status: {
            ...relay.browser, phase: 'ready', progress: 0.5, verifiedPrefixBytes: 32, verifiedBytes: 32,
            downloadBytesPerSecond: 5000, peers: 3,
          },
        })
      }
      if (method === 'DELETE') {
        const stream = relay.streams.get(id)
        if (!stream) return sendJson(404, { message: streamEndedMessage })
        relay.streams.delete(id)
        relay.stopped.push(id)
        return sendEmpty(204)
      }
    }

    const mediaMatch = /^\/engine\/([^/]+)\/media$/.exec(url.pathname)
    if (mediaMatch) {
      if (method !== 'GET' && method !== 'HEAD') return sendEmpty(405)
      const stream = relay.streams.get(mediaMatch[1])
      if (!stream) return sendJson(404, { message: streamEndedMessage })
      if (!relay.engineOnline) return sendJson(503, { message: engineOfflineMessage })
      const range = rangeOf(incoming.headers.range, media.length)
      if (range === 'invalid') {
        return sendEmpty(416, { 'Content-Range': `bytes */${media.length}` })
      }
      const start = range === 'none' ? 0 : range.start
      const end = range === 'none' ? media.length - 1 : range.end
      const headers: Record<string, string> = {
        'Content-Type': 'video/mp4', 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes',
      }
      if (range !== 'none') headers['Content-Range'] = `bytes ${start}-${end}/${media.length}`
      outgoing.writeHead(range === 'none' ? 200 : 206, { ...cors, ...headers })
      if (method === 'HEAD') return outgoing.end()
      return outgoing.end(media.subarray(start, end + 1))
    }

    return sendJson(404, { message: 'There is no such route on the relay.' })
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  relay.origin = origin
  relay.base = `${origin}/engine`
  relay.reset = () => {
    relay.calls.length = 0
    relay.phones.clear()
    relay.streams.clear()
    relay.stopped.length = 0
    relay.engineOnline = true
    relay.startRefusal = null
    relay.startFileIdx = null
    relay.browser = {}
  }
  let closing: Promise<void> | undefined
  relay.close = () => {
    closing ??= new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })
    return closing
  }
  return relay
}

let relay: FakeRelay

beforeAll(async () => { relay = await startRelay() })
afterAll(async () => { await relay.close() })
beforeEach(() => { relay.reset() })
afterEach(() => { vi.unstubAllEnvs() })

function memoryStorage(initial: [string, string][] = []): Preferences & { saved: Map<string, string> } {
  const saved = new Map(initial)
  return {
    saved,
    get: (key) => saved.get(`tandem.${key}`) ?? null,
    set: (key, value) => { saved.set(`tandem.${key}`, value) },
    remove: (key) => { saved.delete(`tandem.${key}`) },
  }
}

function seeded(storageRelay: FakeRelay, token = storedToken, known = true): Preferences & { saved: Map<string, string> } {
  const storage = memoryStorage()
  storage.set(relayTokenKey, token)
  if (known) storageRelay.phones.add(token)
  return storage
}

function harness(
  storage: Preferences & { saved: Map<string, string> } = memoryStorage(),
  options: { checkAtStart?: boolean } = {},
) {
  const engine = createRelayEngine({ url: relay.base, storage, checkAtStart: options.checkAtStart })
  return { ...engine, saved: storage.saved, storage }
}

function stored(phone: { saved: Map<string, string> }): string {
  const token = phone.saved.get(`tandem.${relayTokenKey}`)
  if (!token) throw new Error('Expected a stored relay token.')
  return token
}

describe('Use my computer: pairing through the relay', () => {
  test('pairing sends the code and device name without a token, stores the token and names the computer', async () => {
    const phone = harness()
    const listener = vi.fn()
    phone.link.subscribe(listener)
    expect(phone.link.via).toBe('relay')
    expect(phone.link.getState()).toEqual({ phase: 'unpaired' })
    await phone.link.pair('123 456')
    const call = relay.calls.at(-1)
    expect(call).toMatchObject({ method: 'POST', path: '/engine/pair' })
    expect(call?.authorization).toBeUndefined()
    expect(call?.contentType).toMatch(/^application\/json/i)
    expect(call?.body).toEqual({ code: '123456', name: deviceLabel() })
    const issued = stored(phone)
    expect(issued).toMatch(/^[0-9a-f]{32}$/)
    expect(relay.phones.has(issued)).toBe(true)
    expect(phone.saved.get(`tandem.${relayTokenKey}`)).toBe(issued)
    expect(phone.link.getState()).toEqual({ phase: 'paired', name: computerName })
    expect(listener).toHaveBeenCalled()
  })

  test('a wrong code throws the relay sentence as is and nothing is stored', async () => {
    const phone = harness()
    await expect(phone.link.pair('000000')).rejects.toThrow(wrongCodeMessage)
    expect(relay.calls.at(-1)?.body).toEqual({ code: '000000', name: deviceLabel() })
    expect(phone.saved.size).toBe(0)
    expect(phone.link.getState().phase).toBe('unpaired')
  })
})

describe('Use my computer: the token and status through the relay', () => {
  test('every request after pairing carries the bearer token', async () => {
    const phone = harness()
    await phone.link.pair('123456')
    const issued = stored(phone)
    await phone.link.check()
    const handle = await phone.engine.start(request)
    await phone.engine.status(handle.id)
    await phone.engine.stop(handle.id)
    await phone.link.forget()
    const later = relay.calls.slice(1)
    expect(later.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /engine/status',
      'POST /engine/streams',
      `GET /engine/streams/${handle.id}`,
      `DELETE /engine/streams/${handle.id}`,
      'DELETE /engine/pair',
    ])
    for (const call of later) expect(call.authorization).toBe(`Bearer ${issued}`)
  })

  test('requests with a JSON body carry Content-Type application/json', async () => {
    const phone = harness()
    await phone.link.pair('123456')
    await phone.engine.start(request)
    await phone.link.check()
    const pairCall = relay.calls.find((call) => call.method === 'POST' && call.path === '/engine/pair')
    const startCall = relay.calls.find((call) => call.method === 'POST' && call.path === '/engine/streams')
    const statusCall = relay.calls.find((call) => call.method === 'GET' && call.path === '/engine/status')
    expect(pairCall?.contentType).toMatch(/^application\/json/i)
    expect(startCall?.contentType).toMatch(/^application\/json/i)
    expect(statusCall?.contentType).toBeUndefined()
  })

  test('a paired phone whose computer is online is paired with its name', async () => {
    const phone = harness(seeded(relay))
    expect(phone.link.getState().phase).toBe('checking')
    await phone.link.check()
    expect(phone.link.getState()).toEqual({ phase: 'paired', name: computerName })
    expect(relay.calls).toHaveLength(1)
    expect(relay.calls[0]).toMatchObject({ method: 'GET', path: '/engine/status', authorization: `Bearer ${storedToken}` })
  })

  test('a paired phone whose computer is offline is disconnected and keeps the name', async () => {
    relay.engineOnline = false
    const phone = harness(seeded(relay))
    await phone.link.check()
    expect(phone.link.getState()).toEqual({ phase: 'disconnected', name: computerName })
  })

  test('a visitor with no token is unpaired at once and the relay is not asked', async () => {
    const phone = harness()
    expect(phone.link.getState()).toEqual({ phase: 'unpaired' })
    await phone.link.check()
    expect(phone.link.getState()).toEqual({ phase: 'unpaired' })
    expect(relay.calls).toEqual([])
  })

  test('an unknown token makes the phone unpaired, drops the token, and the next request has no Authorization', async () => {
    const unknownToken = 'f'.repeat(64)
    const phone = harness(seeded(relay, unknownToken, false))
    await phone.link.check()
    expect(phone.link.getState().phase).toBe('unpaired')
    expect(phone.saved.has(`tandem.${relayTokenKey}`)).toBe(false)
    expect(relay.calls).toHaveLength(1)
    expect(relay.calls[0]).toMatchObject({ method: 'GET', path: '/engine/status', authorization: `Bearer ${unknownToken}` })
    await phone.link.check()
    expect(relay.calls).toHaveLength(1)
    await phone.link.pair('123456')
    expect(relay.calls).toHaveLength(2)
    expect(relay.calls[1]).toMatchObject({ method: 'POST', path: '/engine/pair' })
    expect(relay.calls[1]?.authorization).toBeUndefined()
    expect(phone.link.getState()).toEqual({ phase: 'paired', name: computerName })
  })
})

describe('Use my computer: torrents through the relay', () => {
  test('starting sends the magnet and file hints with the token and returns the relay address and file index', async () => {
    const phone = harness()
    await phone.link.pair('123456')
    const issued = stored(phone)
    relay.startFileIdx = 5
    const handle = await phone.engine.start(request)
    const call = relay.calls.at(-1)
    expect(call).toMatchObject({ method: 'POST', path: '/engine/streams', authorization: `Bearer ${issued}` })
    expect(call?.contentType).toMatch(/^application\/json/i)
    const body = call?.body as { magnet?: string } | undefined
    expect(body?.magnet).toMatch(/^magnet:\?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/)
    expect(call?.body).toMatchObject({ fileIdx: 2, filename: 'Movie.2024.mkv' })
    const id = [...relay.streams.keys()][0]
    expect(handle).toEqual({ id, url: `${relay.base}/${id}/media`, fileIdx: 5 })
    expect(handle.url).toBe(relay.streams.get(id)?.url)
    expect(handle.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/engine\/[0-9a-f]{32}\/media$/)
  })

  test('browser flags survive start and status, including false and absent values', async () => {
    const phone = harness()
    await phone.link.pair('123456')
    relay.browser = { indexAtEnd: true, browserPlayable: true }
    const handle = await phone.engine.start(request)
    expect(handle).toMatchObject(relay.browser)
    expect(await phone.engine.status(handle.id)).toMatchObject({ ...relay.browser, progress: 0.5 })
    relay.browser = { indexAtEnd: false, browserPlayable: false }
    expect(await phone.engine.status(handle.id)).toMatchObject(relay.browser)
    relay.browser = { indexAtEnd: 'false', browserPlayable: 0 }
    const invalid = await phone.engine.status(handle.id)
    expect(invalid.browserPlayable).toBeUndefined()
    expect(invalid.indexAtEnd).toBeUndefined()
  })

  test('missing file hints are sent as null so the computer picks the file', async () => {
    const phone = harness()
    await phone.link.pair('123456')
    await phone.engine.start({ infoHash })
    expect(relay.calls.at(-1)?.body).toMatchObject({ fileIdx: null, filename: null })
    expect((relay.calls.at(-1)?.body as { magnet?: string } | undefined)?.magnet).toContain(`urn:btih:${infoHash}`)
  })

  test('an unpaired phone cannot start a torrent and the relay is not asked', async () => {
    const phone = harness()
    await expect(phone.engine.start(request)).rejects.toThrow(computerUnavailableMessage)
    expect(relay.calls).toEqual([])
  })

  test('a phone whose computer is offline on the relay cannot start a torrent', async () => {
    relay.engineOnline = false
    const phone = harness(seeded(relay))
    await phone.link.check()
    expect(phone.link.getState().phase).toBe('disconnected')
    await expect(phone.engine.start(request)).rejects.toThrow(engineOfflineMessage)
    expect(relay.calls.map((call) => `${call.method} ${call.path}`)).toEqual(['GET /engine/status'])
  })

  test('the relay refusal reaches the caller unchanged and the phone stays paired', async () => {
    relay.startRefusal = { status: 422, message: refusal }
    const phone = harness()
    await phone.link.pair('123456')
    await expect(phone.engine.start(request)).rejects.toThrow(refusal)
    expect(phone.link.getState()).toEqual({ phase: 'paired', name: computerName })
    expect(relay.streams.size).toBe(0)
  })

  test('a stream that answers 410 ends with the offline message and the phone stays paired', async () => {
    const phone = harness()
    await phone.link.pair('123456')
    const handle = await phone.engine.start(request)
    relay.engineOnline = false
    expect(await phone.engine.status(handle.id)).toEqual({
      phase: 'error', progress: 0, downloadBytesPerSecond: 0, peers: 0, message: engineOfflineMessage,
    })
    expect(phone.link.getState()).toEqual({ phase: 'paired', name: computerName })
  })

  test('a stream that answers 404 ends with the ended message and the phone stays paired', async () => {
    const phone = harness()
    await phone.link.pair('123456')
    const handle = await phone.engine.start(request)
    relay.streams.delete(handle.id)
    expect(await phone.engine.status(handle.id)).toEqual({
      phase: 'error', progress: 0, downloadBytesPerSecond: 0, peers: 0, message: streamEndedMessage,
    })
    expect(phone.link.getState()).toEqual({ phase: 'paired', name: computerName })
  })

  test('a phone the relay forgot mid-play becomes unpaired at once and its token is dropped', async () => {
    const phone = harness()
    await phone.link.pair('123456')
    const handle = await phone.engine.start(request)
    relay.phones.clear()
    expect(await phone.engine.status(handle.id)).toEqual({
      phase: 'error', progress: 0, downloadBytesPerSecond: 0, peers: 0, message: unknownPhoneMessage,
    })
    expect(phone.link.getState().phase).toBe('unpaired')
    expect(phone.saved.has(`tandem.${relayTokenKey}`)).toBe(false)
  })
})

describe('Use my computer: offline, forgetting and startup through the relay', () => {
  test('a relay that is not there marks the phone offline, start says so, and stop stays quiet', async () => {
    const dead = await startRelay()
    const url = dead.base
    const storage = seeded(dead)
    const phone = createRelayEngine({ url, storage })
    await dead.close()
    await phone.link.check()
    expect(phone.link.getState().phase).toBe('offline')
    await expect(phone.engine.start(request)).rejects.toThrow(computerOfflineMessage)
    await expect(phone.engine.stop('stream-1')).resolves.toBeUndefined()
  })

  test('status polls against a dead relay throw twice and then end the stream with the offline sentence', async () => {
    const temporary = await startRelay()
    const storage = memoryStorage()
    const phone = createRelayEngine({ url: temporary.base, storage })
    try {
      await phone.link.pair('123456')
      await temporary.close()
      await expect(phone.engine.status('stream-1')).rejects.toThrow(computerOfflineMessage)
      await expect(phone.engine.status('stream-1')).rejects.toThrow(computerOfflineMessage)
      expect(await phone.engine.status('stream-1')).toEqual({
        phase: 'error', progress: 0, downloadBytesPerSecond: 0, peers: 0, message: computerOfflineMessage,
      })
      await phone.link.check()
      expect(phone.link.getState().phase).toBe('offline')
    } finally {
      await temporary.close()
    }
  })

  test('forgetting sends DELETE with the bearer, clears the token and state, and a second forget sends nothing', async () => {
    const phone = harness()
    await phone.link.pair('123456')
    const issued = stored(phone)
    await phone.link.forget()
    const call = relay.calls.at(-1)
    expect(call).toMatchObject({ method: 'DELETE', path: '/engine/pair', authorization: `Bearer ${issued}` })
    expect(relay.phones.has(issued)).toBe(false)
    expect(phone.saved.has(`tandem.${relayTokenKey}`)).toBe(false)
    expect(phone.link.getState().phase).toBe('unpaired')
    const before = relay.calls.length
    await phone.link.forget()
    expect(relay.calls).toHaveLength(before)
  })

  test('forgetting when the relay cannot be reached still clears this phone', async () => {
    const dead = await startRelay()
    const url = dead.base
    await dead.close()
    const storage = memoryStorage()
    storage.set(relayTokenKey, storedToken)
    const phone = createRelayEngine({ url, storage })
    await phone.link.forget()
    expect(storage.saved.has(`tandem.${relayTokenKey}`)).toBe(false)
    expect(phone.link.getState().phase).toBe('unpaired')
  })

  test('checkAtStart asks the relay at once when a token is stored', async () => {
    const phone = harness(seeded(relay), { checkAtStart: true })
    expect(phone.link.getState().phase).toBe('checking')
    await expect.poll(() => phone.link.getState()).toEqual({ phase: 'paired', name: computerName })
    expect(relay.calls.map((call) => `${call.method} ${call.path}`)).toEqual(['GET /engine/status'])
    expect(relay.calls[0]?.authorization).toBe(`Bearer ${storedToken}`)
  })

  test('checkAtStart without a token asks nothing and is unpaired at once', async () => {
    const phone = harness(memoryStorage(), { checkAtStart: true })
    expect(phone.link.getState()).toEqual({ phase: 'unpaired' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(relay.calls).toEqual([])
    expect(phone.link.getState()).toEqual({ phase: 'unpaired' })
  })

  test('the build-time engine address is used when no url is given', async () => {
    vi.stubEnv('VITE_ENGINE_URL', relay.base)
    const storage = memoryStorage()
    const phone = createRelayEngine({ storage })
    await phone.link.pair('123456')
    expect(relay.calls).toHaveLength(1)
    expect(relay.calls[0]).toMatchObject({ method: 'POST', path: '/engine/pair' })
    expect(phone.link.getState()).toEqual({ phase: 'paired', name: computerName })
  })

  test('trailing slashes in the build-time address are tolerated', async () => {
    vi.stubEnv('VITE_ENGINE_URL', `${relay.base}///`)
    const storage = memoryStorage()
    const phone = createRelayEngine({ storage })
    await phone.link.pair('123456')
    expect(relay.calls).toHaveLength(1)
    expect(relay.calls[0]).toMatchObject({ method: 'POST', path: '/engine/pair' })
    expect(phone.link.getState()).toEqual({ phase: 'paired', name: computerName })
  })
})
