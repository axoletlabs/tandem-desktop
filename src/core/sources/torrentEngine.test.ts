import { expect, test } from 'vitest'
import type { TorrentFileEntry } from './fileSelection'
import type { TorrentBackend, TorrentSession } from './torrentEngine'
import { createTorrentEngine, magnetFor } from './torrentEngine'

const hash = 'abcdef0123456789abcdef0123456789abcdef01'
const torrentFiles: TorrentFileEntry[] = [
  { index: 0, name: 'readme.txt', path: 'Movie/readme.txt', length: 1_000 },
  { index: 1, name: 'Movie.sample.mkv', path: 'Movie/Movie.sample.mkv', length: 5_000 },
  { index: 2, name: 'Movie.mkv', path: 'Movie/Movie.mkv', length: 100_000 },
  { index: 3, name: 'Movie.en.srt', path: 'Movie/Movie.en.srt', length: 2_000 },
  { index: 4, name: 'pad', path: 'Movie/pad', length: 0, isPad: true },
]

function session(id: string, files: TorrentFileEntry[] = torrentFiles): TorrentSession {
  return { id, baseUrl: `http://127.0.0.1:9/torrents/${id}`, infoHash: hash, name: 'Movie', files }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

function makeBackend(overrides: Partial<TorrentBackend> = {}) {
  const calls = {
    opened: [] as string[],
    activated: [] as Array<[string, number]>,
    closed: [] as string[],
  }
  let nextId = 0
  const backend: TorrentBackend = {
    open(magnet) {
      calls.opened.push(magnet)
      nextId += 1
      return Promise.resolve(session(String(nextId)))
    },
    activate(_magnet, id, fileIdx) {
      calls.activated.push([id, fileIdx])
      return Promise.resolve(session(id))
    },
    status() {
      return Promise.resolve({ phase: 'ready', progress: 1, downloadBytesPerSecond: 2, peers: 3 })
    },
    close(id) {
      calls.closed.push(id)
      return Promise.resolve()
    },
    ...overrides,
  }
  return { engine: createTorrentEngine(backend), calls }
}

test('streams the file picked from the resolved file list', async () => {
  const { engine, calls } = makeBackend()
  const handle = await engine.start({
    infoHash: hash.toUpperCase(),
    filename: 'Movie.mkv',
    trackers: ['tracker:udp://tracker.example:1/announce'],
  })

  expect(handle).toEqual({
    id: '1',
    url: 'http://127.0.0.1:9/torrents/1/stream/2',
    fileIdx: 2,
  })
  expect(calls.activated).toEqual([['1', 2]])
  expect(calls.opened[0]).toContain('magnet:?xt=urn:btih:abcdef0123456789abcdef0123456789abcdef01')
  expect(calls.opened[0]).toContain('tr=udp%3A%2F%2Ftracker.example%3A1%2Fannounce')
  expect(calls.opened[0]).toContain('tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce')
})

test('an addon index wins over the largest file', async () => {
  const { engine } = makeBackend()
  const handle = await engine.start({ infoHash: hash, fileIdx: 1 })
  expect(handle.fileIdx).toBe(1)
})

test('a requested filename wins before size heuristics', async () => {
  const { engine } = makeBackend()
  const handle = await engine.start({ infoHash: hash, filename: 'Movie.en.srt' })
  expect(handle.fileIdx).toBe(3)
})

test('an invalid hash never opens the engine', async () => {
  const { engine, calls } = makeBackend()
  await expect(engine.start({ infoHash: 'nope' })).rejects.toThrow('Invalid info hash')
  expect(calls.opened).toHaveLength(0)
})

test('a torrent without a playable file releases its session', async () => {
  const { engine, calls } = makeBackend({ open: () => Promise.resolve(session('9', [])) })
  await expect(engine.start({ infoHash: hash })).rejects.toThrow('no playable file')
  expect(calls.closed).toEqual(['9'])
})

test('aborting while metadata resolves closes the late session', async () => {
  const opening = deferred<TorrentSession>()
  const { engine, calls } = makeBackend({ open: () => opening.promise })
  const controller = new AbortController()
  const started = engine.start({ infoHash: hash }, controller.signal)

  controller.abort()
  await expect(started).rejects.toMatchObject({ name: 'AbortError' })
  opening.resolve(session('7'))
  await new Promise((resolve) => setTimeout(resolve, 0))

  expect(calls.closed).toEqual(['7'])
  expect(calls.activated).toEqual([])
})

test('a superseded start releases the session it had opened', async () => {
  const firstOpening = deferred<TorrentSession>()
  let opens = 0
  const { engine, calls } = makeBackend({
    open: () => {
      opens += 1
      return opens === 1 ? firstOpening.promise : Promise.resolve(session('2'))
    },
  })

  const first = engine.start({ infoHash: hash })
  const second = await engine.start({ infoHash: hash })
  expect(second.id).toBe('2')

  firstOpening.resolve(session('1'))
  await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  expect(calls.closed).toContain('1')
})

test('a new source stops the previous stream and stop releases the current one', async () => {
  const { engine, calls } = makeBackend()
  const first = await engine.start({ infoHash: hash, fileIdx: 1 })
  const second = await engine.start({ infoHash: hash, fileIdx: 2 })
  expect(calls.closed).toEqual([first.id])

  await engine.stop(second.id)
  expect(calls.closed).toEqual([first.id, second.id])
})

test('status reports the native progress, speed and peers', async () => {
  const { engine } = makeBackend()
  await expect(engine.status('1')).resolves.toEqual({
    phase: 'ready',
    progress: 1,
    downloadBytesPerSecond: 2,
    peers: 3,
  })
})

test('the magnet carries defaults and no localhost address', () => {
  const magnet = magnetFor({ infoHash: hash, trackers: ['udp://tracker.example:1/announce'] })
  expect(magnet).toContain('tr=udp%3A%2F%2Ftracker.example%3A1%2Fannounce')
  expect(magnet).toContain('tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce')
  expect(magnet).not.toContain('127.0.0.1')
})

test('the browser engine refuses torrent sources without engine activity', async () => {
  const { browserTorrentEngine } = await import('../../native/torrentEngine')
  await expect(browserTorrentEngine.start({ infoHash: hash }))
    .rejects.toThrow('Torrent sources need the desktop app.')
  await expect(browserTorrentEngine.status('1'))
    .rejects.toThrow('Torrent sources need the desktop app.')
  await expect(browserTorrentEngine.stop('1')).resolves.toBeUndefined()
})

test('the first two distinct swarms start together and a click claims only its own lease', async () => {
  const { engine, calls } = makeBackend()
  const second = { infoHash: 'b'.repeat(40) }
  const release = engine.preload?.([{ infoHash: hash }, { infoHash: hash, fileIdx: 1 }, second, { infoHash: 'c'.repeat(40) }])
  expect(calls.opened).toHaveLength(2)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(calls.activated).toEqual([])
  const selection = await engine.start(second)
  expect(calls.activated).toEqual([['2', 2]])
  release?.()
  expect(selection.id).toBe('2')
  expect(calls.opened).toHaveLength(2)
  expect(calls.closed).toEqual(['1'])
})

test('an episode change cannot claim a different file of the same swarm', async () => {
  const { engine, calls } = makeBackend()
  const release = engine.preload?.([{ infoHash: hash, fileIdx: 2 }])
  const selection = await engine.start({ infoHash: hash, fileIdx: 1 })
  release?.()
  expect(selection.fileIdx).toBe(1)
  expect(calls.closed).toEqual(['1'])
})

test('disposal releases late metadata and never activates the abandoned download', async () => {
  const opening = deferred<TorrentSession>()
  const { engine, calls } = makeBackend({ open: () => opening.promise })
  const release = engine.preload?.([{ infoHash: hash }])
  release?.()
  opening.resolve(session('8'))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(calls.closed).toEqual(['8'])
  expect(calls.activated).toEqual([])
})

test('an aborted click on a warming torrent releases its pending lease', async () => {
  const opening = deferred<TorrentSession>()
  const { engine, calls } = makeBackend({ open: () => opening.promise })
  const release = engine.preload?.([{ infoHash: hash }])
  const controller = new AbortController()
  const selection = engine.start({ infoHash: hash }, controller.signal)
  controller.abort()
  await expect(selection).rejects.toMatchObject({ name: 'AbortError' })
  release?.()
  opening.resolve(session('9'))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(calls.closed).toEqual(['9'])
})

test('a selection cancels peer discovery for the unused source', async () => {
  const lookups: AbortSignal[] = []
  const { engine } = makeBackend({
    open: (_magnet, rank, signal) => {
      if (signal) lookups.push(signal)
      return rank === 1 ? Promise.resolve(session('1')) : new Promise<TorrentSession>((_, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('cancelled')))
      })
    },
  })
  const release = engine.preload?.([{ infoHash: hash }, { infoHash: 'b'.repeat(40) }])
  await engine.start({ infoHash: hash })
  release?.()
  expect(lookups.map((signal) => signal.aborted)).toEqual([false, true])
})
