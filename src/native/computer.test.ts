import { describe, expect, test, vi } from 'vitest'
import {
  computerBoot, computerOfflineMessage, computerTokenKey, computerUnavailableMessage, createComputer, deviceLabel,
  pairingCodeDigits, unknownPhoneMessage,
} from './computer'
import type { ComputerOptions } from './computer'
import type { Preferences } from './preferences'
import type { TorrentRequest } from '../core/sources/torrentEngine'

const infoHash = 'a'.repeat(40)
const request: TorrentRequest = { infoHash, fileIdx: 2, filename: 'Movie.2024.mkv', trackers: ['udp://tracker.example:1337/announce'] }
const token = 't'.repeat(64)
const refusal = 'The torrent took too long to find peers. Try another source.'

type Responder = (path: string, init: RequestInit) => Response | Promise<Response>

/** A computer that answers everything the way the desktop server does. */
const healthy: Responder = (path, init) => {
  if (path === '/__tandem/status') {
    return Response.json({ version: '0.1.3', computer: 'DESKTOP-7', paired: new Headers(init.headers).has('authorization') })
  }
  if (path === '/__tandem/pair') {
    if (init.method === 'DELETE') return new Response(null, { status: 204 })
    return Response.json({ token, computer: 'DESKTOP-7' })
  }
  if (path === '/__tandem/streams' && init.method === 'POST') {
    return Response.json({ id: 'stream-1', url: '/__tandem/streams/stream-1/media', fileIdx: 2 })
  }
  if (path === '/__tandem/streams/stream-1') {
    if (init.method === 'DELETE') return new Response(null, { status: 204 })
    return Response.json({ status: { phase: 'ready', progress: 0.2, verifiedBytes: 10, downloadBytesPerSecond: 5000, peers: 3 } })
  }
  return new Response(JSON.stringify({ message: 'not found' }), { status: 404 })
}

const unauthorized: Responder = () => new Response(JSON.stringify({ message: 'Unknown phone.' }), { status: 401 })

function memoryStorage(initial: [string, string][] = []): Preferences & { saved: Map<string, string> } {
  const saved = new Map(initial)
  return {
    saved,
    get: (key) => saved.get(`tandem.${key}`) ?? null,
    set: (key, value) => { saved.set(`tandem.${key}`, value) },
    remove: (key) => { saved.delete(`tandem.${key}`) },
  }
}

function harness(responder: Responder = healthy, paired = false, storage: Preferences = memoryStorage()) {
  if (paired && !storage.get(computerTokenKey)) storage.set(computerTokenKey, token)
  const calls: Array<{ path: string; method: string; headers: Headers; body: unknown }> = []
  const options: ComputerOptions = {
    storage,
    origin: 'http://192.168.1.50:8988',
    fetcher: async (input, init) => {
      const path = new URL(input, 'http://192.168.1.50:8988').pathname
      const method = init?.method ?? 'GET'
      calls.push({
        path, method, headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      })
      return responder(path, { ...init, method })
    },
  }
  return { ...createComputer(options), saved: (storage as unknown as { saved: Map<string, string> }).saved, calls }
}

/** Never answers unless the caller gives up. */
function hanging(_input: string, init?: RequestInit): Promise<Response> {
  return new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  })
}

describe('Use my computer: pairing state', () => {
  test('a phone without a token is unpaired as soon as the computer answers', async () => {
    const phone = harness()
    expect(phone.link.getState()).toEqual({ phase: 'checking' })
    await phone.link.check()
    expect(phone.link.getState()).toEqual({ phase: 'unpaired', version: '0.1.3', name: 'DESKTOP-7' })
  })

  test('pairing sends the six digits, keeps the token and remembers the computer', async () => {
    const phone = harness()
    const listener = vi.fn()
    phone.link.subscribe(listener)
    await phone.link.pair('123 456')
    expect(phone.calls.at(-1)).toMatchObject({ path: '/__tandem/pair', method: 'POST', body: { code: '123456' } })
    expect(phone.calls.at(-1)?.headers.has('authorization')).toBe(false)
    expect(phone.saved.get(`tandem.${computerTokenKey}`)).toBe(token)
    expect(phone.link.getState()).toEqual({ phase: 'paired', version: undefined, name: 'DESKTOP-7' })
    expect(listener).toHaveBeenCalled()
  })

  test('forgetting this phone tells the computer, then lets go of the token', async () => {
    const phone = harness()
    await phone.link.pair('123456')
    await phone.link.forget()
    expect(phone.calls.at(-1)).toMatchObject({ path: '/__tandem/pair', method: 'DELETE' })
    expect(phone.calls.at(-1)?.headers.get('authorization')).toBe(`Bearer ${token}`)
    expect(phone.saved.has(`tandem.${computerTokenKey}`)).toBe(false)
    expect(phone.link.getState()).toEqual({ phase: 'unpaired', version: undefined, name: 'DESKTOP-7' })
    // With nothing to forget, the computer is not asked again.
    await phone.link.forget()
    expect(phone.calls).toHaveLength(2)
  })

  test('a phone in private mode, whose storage keeps nothing, still works for this visit', async () => {
    const refusing: Preferences = {
      get: () => null,
      set: () => { throw new DOMException('The quota was exceeded.', 'QuotaExceededError') },
      remove: () => { throw new DOMException('The quota was exceeded.', 'QuotaExceededError') },
    }
    const phone = harness(healthy, false, refusing)
    await phone.link.pair('123456')
    expect(phone.link.getState().phase).toBe('paired')
    const handle = await phone.engine.start(request)
    expect(handle.id).toBe('stream-1')
    expect(phone.calls.at(-1)?.headers.get('authorization')).toBe(`Bearer ${token}`)
    expect(() => phone.link.forget()).not.toThrow()
  })

  test('a stored token travels as a bearer header and keeps the phone paired across checks', async () => {
    const phone = harness(healthy, true)
    await phone.link.check()
    expect(phone.calls.at(-1)?.headers.get('authorization')).toBe(`Bearer ${token}`)
    expect(phone.link.getState()).toEqual({ phase: 'paired', version: '0.1.3', name: 'DESKTOP-7' })
  })

  test('checks that overlap share one request', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const phone = harness(async (path, init) => {
      await gate
      return healthy(path, init)
    }, true)
    const first = phone.link.check()
    const second = phone.link.check()
    expect(second).toBe(first)
    expect(phone.calls).toHaveLength(1)
    release()
    await first
    expect(phone.calls).toHaveLength(1)
    expect(phone.link.getState().phase).toBe('paired')
  })

  test('a computer that does not answer marks the phone offline, and a later answer repairs it', async () => {
    let up = true
    const phone = harness((path, init) => {
      if (!up) throw new TypeError('Failed to fetch')
      return healthy(path, init)
    })
    await phone.link.pair('123456')
    up = false
    await phone.link.check()
    expect(phone.link.getState().phase).toBe('offline')
    up = true
    await phone.link.check()
    expect(phone.link.getState()).toEqual({ phase: 'paired', version: '0.1.3', name: 'DESKTOP-7' })
  })

  test('a computer that no longer knows the token makes the phone unpaired and the token is dropped', async () => {
    const phone = harness(unauthorized, true)
    await phone.link.check()
    expect(phone.link.getState().phase).toBe('unpaired')
    expect(phone.saved.has(`tandem.${computerTokenKey}`)).toBe(false)
    // The second look went without a token.
    expect(phone.calls).toHaveLength(2)
    expect(phone.calls[1]?.headers.has('authorization')).toBe(false)
    await expect(phone.engine.start(request)).rejects.toThrow(computerUnavailableMessage)
  })

  test('a wrong code is the computer\'s sentence, not a crash', async () => {
    const phone = harness(() => new Response(JSON.stringify({ message: 'That code is wrong or has expired.' }), { status: 400 }))
    await expect(phone.link.pair('000000')).rejects.toThrow('That code is wrong or has expired.')
    expect(phone.saved.size).toBe(0)
  })

  test('pairing names the phone after its browser, never after a hostname', async () => {
    const phone = harness()
    await phone.link.pair('123456')
    expect(phone.calls.at(-1)?.body).toMatchObject({ name: 'Phone' })
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Version/18.2 Mobile/15E148 Safari/604.1')).toBe('iPhone')
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36')).toBe('Pixel 8 Pro')
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('Windows')
    expect(deviceLabel('Mozilla/5.0 (X11; Linux x86_64)')).toBe('Linux')
    expect(deviceLabel('')).toBe('Phone')
  })

  test('only digits count, six at most, and the marker block must hold a version', () => {
    expect(pairingCodeDigits('12 3456')).toBe('123456')
    expect(pairingCodeDigits('abc12')).toBe('12')
    expect(pairingCodeDigits('123456789')).toBe('123456')
    const page = (text: string | null) => ({ getElementById: () => (text === null ? null : { textContent: text }) }) as unknown as Document
    expect(computerBoot(page('{"version":"0.1.3"}'))).toEqual({ version: '0.1.3' })
    expect(computerBoot(page(null))).toBeUndefined()
    expect(computerBoot(page('{not json'))).toBeUndefined()
    expect(computerBoot(page('{"version":3}'))).toBeUndefined()
    expect(computerBoot(page('[]'))).toBeUndefined()
    expect(computerBoot(undefined)).toBeUndefined()
  })
})

describe('Use my computer: the torrent engine through the computer', () => {
  test('an unpaired phone cannot start a torrent', async () => {
    const phone = harness()
    await phone.link.check()
    await expect(phone.engine.start(request)).rejects.toThrow(computerUnavailableMessage)
    expect(phone.calls.map((call) => call.path)).toEqual(['/__tandem/status'])
  })

  test('a phone whose computer is silent says so, in those words', async () => {
    const quiet = harness(() => { throw new TypeError('Failed to fetch') }, true)
    await quiet.link.check()
    expect(quiet.link.getState().phase).toBe('offline')
    await expect(quiet.engine.start(request)).rejects.toThrow(computerOfflineMessage)
  })

  test('starting sends the magnet and file hints with the token and returns a playable URL', async () => {
    const phone = harness()
    await phone.link.pair('123456')
    const handle = await phone.engine.start(request)
    const call = phone.calls.at(-1)
    expect(call?.method).toBe('POST')
    expect(call?.headers.get('authorization')).toBe(`Bearer ${token}`)
    expect(call?.headers.get('content-type')).toBe('application/json')
    const body = call?.body as { magnet?: string } | undefined
    expect(body?.magnet).toMatch(/^magnet:\?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/)
    expect(call?.body).toMatchObject({ fileIdx: 2, filename: 'Movie.2024.mkv' })
    expect(handle).toEqual({ id: 'stream-1', url: 'http://192.168.1.50:8988/__tandem/streams/stream-1/media', fileIdx: 2 })
    expect(await phone.engine.status('stream-1')).toMatchObject({ phase: 'ready', peers: 3 })
    await phone.engine.stop('stream-1')
    expect(phone.calls.at(-1)?.method).toBe('DELETE')
  })

  test('the Wi-Fi transport keeps the same browser flags at start and on each poll', async () => {
    const flags = { indexAtEnd: true, browserPlayable: true }
    const phone = harness((path, init) => {
      if (path === '/__tandem/streams') return Response.json({ id: 'one', url: '/one/media', ...flags })
      if (path.endsWith('/one')) return Response.json({ status: { phase: 'ready', progress: 0.37, ...flags } })
      return healthy(path, init)
    })
    await phone.link.pair('123456')
    const handle = await phone.engine.start(request)
    expect(handle).toMatchObject(flags)
    expect(await phone.engine.status(handle.id)).toMatchObject({ ...flags, progress: 0.37 })
  })

  test('a missing file index is sent as null so the computer picks the file', async () => {
    const phone = harness()
    await phone.link.pair('123456')
    await phone.engine.start({ infoHash })
    expect(phone.calls.at(-1)?.body).toMatchObject({ fileIdx: null, filename: null })
  })

  test('the caller may give up a start while the computer is still thinking', async () => {
    const slow = createComputer({
      storage: memoryStorage(),
      origin: 'http://192.168.1.50:8988',
      fetcher: async (input, init) => (input.endsWith('/pair') ? Response.json({ token, computer: 'DESKTOP-7' }) : hanging(input, init)),
    })
    await slow.link.pair('123456')
    const controller = new AbortController()
    const starting = slow.engine.start(request, controller.signal)
    controller.abort()
    await expect(starting).rejects.toMatchObject({ name: 'AbortError' })
    // Giving up is not the computer's fault.
    expect(slow.link.getState().phase).toBe('paired')
  })

  test('a request that never answers, or whose body stalls, is given up after its timeout', async () => {
    vi.useFakeTimers()
    try {
      const stalled = (_input: string, init?: RequestInit) => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
        pull: (controller) => new Promise<void>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
          controller.enqueue(new TextEncoder().encode('{"version":'))
        }),
      }), { status: 200 }))
      for (const fetcher of [hanging, stalled]) {
        const slow = createComputer({ storage: memoryStorage(), origin: 'http://192.168.1.50:8988', fetcher })
        const checking = slow.link.check()
        // Five seconds is the status timeout; nothing happens before it.
        await vi.advanceTimersByTimeAsync(4_900)
        expect(slow.link.getState()).toEqual({ phase: 'checking' })
        await vi.advanceTimersByTimeAsync(200)
        await checking
        expect(slow.link.getState()).toEqual({ phase: 'offline' })
      }
    } finally {
      vi.useRealTimers()
    }
  })

  test('a stream request that cannot reach the computer fails in one sentence', async () => {
    let up = true
    const phone = harness((path, init) => {
      if (!up) throw new TypeError('Failed to fetch')
      return healthy(path, init)
    })
    await phone.link.pair('123456')
    up = false
    await expect(phone.engine.status('gone')).rejects.toThrow(computerOfflineMessage)
    expect(phone.link.getState().phase).toBe('offline')
    await expect(phone.engine.stop('gone')).resolves.toBeUndefined()
  })

  test('a computer that falls silent mid-play ends the stream after three unanswered polls', async () => {
    let up = true
    const phone = harness((path, init) => {
      if (!up) throw new TypeError('Failed to fetch')
      return healthy(path, init)
    })
    await phone.link.pair('123456')
    up = false
    // A hiccup is forgiven twice, with a look at the computer in between.
    await expect(phone.engine.status('stream-1')).rejects.toThrow(computerOfflineMessage)
    await expect(phone.engine.status('stream-1')).rejects.toThrow(computerOfflineMessage)
    expect(await phone.engine.status('stream-1')).toEqual({
      phase: 'error', progress: 0, downloadBytesPerSecond: 0, peers: 0, message: computerOfflineMessage,
    })
    expect(phone.link.getState().phase).toBe('offline')
    // An answer in between starts the count over.
    up = true
    expect(await phone.engine.status('stream-1')).toMatchObject({ phase: 'ready' })
    up = false
    await expect(phone.engine.status('stream-1')).rejects.toThrow(computerOfflineMessage)
    await expect(phone.engine.status('stream-1')).rejects.toThrow(computerOfflineMessage)
    expect(await phone.engine.status('stream-1')).toMatchObject({ phase: 'error' })
  })

  test('a phone the computer forgot mid-play is told at once, and its stale token is not kept', async () => {
    let revoked = false
    const phone = harness((path, init) => (revoked ? unauthorized(path, init) : healthy(path, init)), true)
    revoked = true
    expect(await phone.engine.status('stream-1')).toEqual({
      phase: 'error', progress: 0, downloadBytesPerSecond: 0, peers: 0, message: unknownPhoneMessage,
    })
    expect(phone.link.getState().phase).toBe('unpaired')
    expect(phone.saved.has(`tandem.${computerTokenKey}`)).toBe(false)
    await expect(phone.engine.start(request)).rejects.toThrow(computerUnavailableMessage)
  })

  test('the computer\'s own refusal reaches the player unchanged', async () => {
    const phone = harness((path, init) => (path === '/__tandem/streams' && init.method === 'POST'
      ? new Response(JSON.stringify({ message: refusal }), { status: 422 })
      : healthy(path, init)))
    await phone.link.pair('123456')
    await expect(phone.engine.start(request)).rejects.toThrow(refusal)
    expect(phone.link.getState().phase).toBe('paired')
  })

  test('a stream the computer ended becomes an error status, so the player stops asking', async () => {
    const ended = 'The stream ended. Play the source again.'
    const phone = harness((path, init) => (path === '/__tandem/streams/stream-1' && init.method === 'GET'
      ? new Response(JSON.stringify({ message: ended }), { status: 410 })
      : healthy(path, init)))
    await phone.link.pair('123456')
    expect(await phone.engine.status('stream-1')).toMatchObject({ phase: 'error', message: ended })
    expect(phone.link.getState().phase).toBe('paired')
  })
})
