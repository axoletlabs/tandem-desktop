import type { TelemetryBatch } from '../core/telemetry'
import { afterEach, expect, test, vi } from 'vitest'
import { initialVideoState } from '../core/playback/video'
import { Telemetry } from '../core/telemetry'
import { observePlayback } from './telemetry'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('the playback adapter counts actual rendering and sends only the category once across sources', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  const sent: TelemetryBatch[] = []
  const meter = new Telemetry({
    storage: { getItem: () => null, setItem: () => {} },
    version: '0.1.1',
    device: () => Promise.resolve({ os: 'Windows 11', abi: 'x86_64', w: 1920, h: 1080, dpi: 96, l: 'en' }),
    send: (batch) => { sent.push(batch); return Promise.resolve(true) },
  })
  const media = { type: 'series', id: 'secret-episode' } as const
  const state = { ...initialVideoState, playing: true, duration: 7200 }
  const video = { getState: () => state, subscribe: () => () => {} }
  const stop = observePlayback(meter, video, media)
  vi.advanceTimersByTime(65_000)
  expect(sent).toHaveLength(0)
  Object.assign(state, { ready: true, buffering: false })
  vi.advanceTimersByTime(31_000)
  stop?.()
  vi.advanceTimersByTime(60_000)
  const finish = observePlayback(meter, video, media)
  vi.advanceTimersByTime(31_000)
  state.position = 7180
  vi.advanceTimersByTime(500)
  state.ended = true
  finish?.()
  await meter.flush()
  expect(JSON.stringify(sent)).not.toContain(media.id)
  expect(sent.flatMap((body) => body.events.map(({ k, t, s }) => ({ k, t, s })))).toEqual([
    { k: 'play', t: 'series' },
    { k: 'watch', s: 60 },
    { k: 'watched', t: 'series' },
  ])
})
