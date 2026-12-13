import { beforeEach, expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { fetchBuiltInStreams } from './addonStreams'
import { fetchTransport } from './fetchTransport'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const call = vi.mocked(invoke)
const url = 'https://torrentio.strem.fun/stream/movie/tt123.json'
beforeEach(() => { call.mockReset() })

test('passes one anonymous lookup through the normal response parser', async () => {
  const body = '{"streams":[]}'
  call.mockResolvedValue({ status: 200, body })
  const transport = fetchTransport(async (url, init) => {
    if (typeof url !== 'string') throw new Error('Expected a URL string')
    const result = await fetchBuiltInStreams(url, init)
    if (!result) throw new Error('Unexpected fallback')
    return result
  })
  expect(await transport.execute({ url, timeoutMs: 25_000 })).toMatchObject({ status: 200, body })
  expect(call).toHaveBeenCalledTimes(1)
  expect(call.mock.calls[0][0]).toBe('stream_sources')
  expect(call.mock.calls[0][1]).toMatchObject({ path: '/stream/movie/tt123.json' })
  expect((call.mock.calls[0][1] as { key: string }).key).toHaveLength(36)
})

test('preserves episode IDs and 404 for the repository', async () => {
  call.mockResolvedValue({ status: 404, body: '' })
  const response = await fetchBuiltInStreams(url.replace('movie/tt123', 'series/tt123:2:4'))
  expect(response?.status).toBe(404)
  expect(call.mock.calls[0][1]).toMatchObject({ path: '/stream/series/tt123:2:4.json' })
})

test('leaves other requests and configured addons on the plugin', async () => {
  for (const other of [url + '?token=private', url.replace('/stream/', '/meta/'),
    url.replace('.fun/', '.fun.example/'), url.replace('/stream/', '/config/stream/')]) {
    expect(await fetchBuiltInStreams(other)).toBeNull()
  }
  expect(await fetchBuiltInStreams(url, { method: 'POST' })).toBeNull()
  expect(await fetchBuiltInStreams(url, { credentials: 'include' })).toBeNull()
  expect(await fetchBuiltInStreams(url, { credentials: 'same-origin' })).toBeNull()
  expect(await fetchBuiltInStreams(url, { headers: { Authorization: 'private' } })).toBeNull()
  expect(call).not.toHaveBeenCalled()
  call.mockResolvedValue(null)
  expect(await fetchBuiltInStreams(url)).toBeNull()
})

test('cancels the matching lookup and ignores a late completion', async () => {
  const controller = new AbortController()
  let resolve!: (value: unknown) => void
  const promise = new Promise<unknown>((done) => { resolve = done })
  call.mockReturnValueOnce(promise).mockResolvedValue(undefined)
  const lookup = fetchBuiltInStreams(url, { signal: controller.signal })
  controller.abort()
  expect(call).toHaveBeenLastCalledWith('cancel_stream_sources', { key: (call.mock.calls[0][1] as { key: string }).key })
  resolve({ status: 200, body: '{}' })
  await expect(lookup).rejects.toMatchObject({ name: 'AbortError' })
  await expect(fetchBuiltInStreams(url, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
  expect(call).toHaveBeenCalledTimes(2)
})

test('an aborted command keeps the caller’s reason even if the native lookup rejects', async () => {
  const controller = new AbortController()
  const reason = new Error('left detail')
  call.mockRejectedValueOnce(null).mockResolvedValue(undefined)
  const lookup = fetchBuiltInStreams(url, { signal: controller.signal })
  controller.abort(reason)
  await expect(lookup).rejects.toBe(reason)
  expect(call).toHaveBeenCalledTimes(2)
})
