import { expect, test } from 'vitest'
import { DiskCache } from './diskCache'
import type { CacheStorageBackend } from './diskCache'

function fakeDisk(clock = () => 5) {
  const files = new Map<string, string>()
  const backend: CacheStorageBackend = {
    get: (name) => Promise.resolve(files.get(name)),
    put(name, value) { files.set(name, value); return Promise.resolve() },
    remove(name) { files.delete(name); return Promise.resolve() },
    keys: () => Promise.resolve([...files.keys()]),
    clear() { files.clear(); return Promise.resolve() },
  }
  return { files, backend, cache: new DiskCache(backend, clock) }
}

test('writes and reads with timestamps', async () => {
  const { cache } = fakeDisk(() => 1_000)
  await cache.write('https://addon.example/a.json', '{"ok":true}')
  const response = await cache.read('https://addon.example/a.json')
  expect(response?.body).toBe('{"ok":true}')
  expect(response?.fetchedAt).toBe(1_000)
  expect(response?.isFresh(5_000, 6_000)).toBe(true)
  expect(response?.isFresh(5_000, 6_001)).toBe(false)
})

test('separates keys and survives missing entries', async () => {
  const { cache } = fakeDisk()
  await cache.write('https://a.example/1', 'one')
  await cache.write('https://a.example/2', 'two')
  expect((await cache.read('https://a.example/1'))?.body).toBe('one')
  expect((await cache.read('https://a.example/2'))?.body).toBe('two')
  expect(await cache.read('https://a.example/3')).toBeUndefined()
})

test('deletes corrupt entries', async () => {
  const { cache, files } = fakeDisk()
  await cache.write('key', 'body')
  const name = [...files.keys()][0]
  files.set(name, 'not-a-valid-header')
  expect(await cache.read('key')).toBeUndefined()
  expect(files.has(name)).toBe(false)
})

test('writes complete entries without leaving temporary files', async () => {
  const { cache, files } = fakeDisk()
  await Promise.all(Array.from({ length: 10 }, (_, index) => cache.write(`key-${index}`, 'body')))
  expect(files.size).toBe(10)
  expect([...files.keys()].every((key) => key.endsWith('.cache'))).toBe(true)
  expect([...files.values()].every((value) => value === 'v1:5\nbody')).toBe(true)
})

test('clear removes cached entries', async () => {
  const { cache, files } = fakeDisk()
  await cache.write('key', 'body')
  await cache.clear()
  expect(files.size).toBe(0)
})

test('a failed clear reports the failure and leaves the queue usable', async () => {
  const { backend, cache, files } = fakeDisk()
  const clear = backend.clear.bind(backend)
  backend.clear = () => Promise.reject(new Error('Unavailable'))
  await expect(cache.clear()).rejects.toThrow('Unavailable')
  await cache.write('new', 'value')
  expect(files.size).toBe(1)
  backend.clear = clear
  await cache.clear()
  expect(files.size).toBe(0)
})
