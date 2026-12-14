import { afterEach, expect, test, vi } from 'vitest'
import fixture from '../../../tests/parity/telemetry.json'
import type { RoomPhase, RoomRole } from '../room/roomModels'
import { Telemetry } from './index'
import type { Device, TelemetryBatch, TelemetryStorage } from './index'

const base = 1_765_000_000_000

const device: Device = {
  os: 'Linux 6.8',
  abi: 'x86_64',
  w: 1470,
  h: 956,
  dpi: 96,
  l: 'en-US',
  gpu: 'Mesa Intel',
}

function memoryStorage(saved = new Map<string, string>()): { storage: TelemetryStorage; saved: Map<string, string> } {
  return {
    saved,
    storage: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => {
        saved.set(key, value)
      },
    },
  }
}

interface Harness {
  saved: Map<string, string>
  batches: TelemetryBatch[]
  telemetry: Telemetry
}

function harness(options: {
  saved?: Map<string, string>
  send?: (batch: TelemetryBatch) => Promise<boolean>
  device?: () => Promise<Device>
} = {}): Harness {
  const { storage, saved } = memoryStorage(options.saved)
  const batches: TelemetryBatch[] = []
  const telemetry = new Telemetry({
    storage,
    version: '0.4.2',
    device: options.device ?? (() => Promise.resolve(device)),
    send:
      options.send ??
      ((batch) => {
        batches.push(batch)
        return Promise.resolve(true)
      }),
  })
  return { saved, batches, telemetry }
}

/** Lets every promise chain started by a public call reach the send stub. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
}

afterEach(() => {
  vi.useRealTimers()
})

test('a foreground open is sent once, and again only after five minutes', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(base)
  const { telemetry, batches } = harness()

  telemetry.appForeground()
  await telemetry.flush()
  expect(batches.map((batch) => batch.events)).toEqual([[{ k: 'open', at: base }]])

  vi.setSystemTime(base + 60_000)
  telemetry.appForeground()
  await telemetry.flush()
  expect(batches).toHaveLength(1)

  vi.setSystemTime(base + 5 * 60_000)
  telemetry.appForeground()
  await telemetry.flush()
  expect(batches[1]?.events).toEqual([{ k: 'open', at: base + 5 * 60_000 }])
})

test('a failed batch survives a restart and is sent once from the stored queue', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(base)
  let online = false
  const saved = new Map<string, string>()
  const firstBatches: TelemetryBatch[] = []
  const first = new Telemetry({
    storage: memoryStorage(saved).storage,
    version: '0.4.2',
    device: () => Promise.resolve(device),
    send: (batch) => {
      firstBatches.push(batch)
      return Promise.resolve(online)
    },
  })

  first.play('movie')
  await first.flush()
  expect(firstBatches).toHaveLength(1)
  expect(firstBatches[0]?.events).toEqual([{ k: 'play', at: base, t: 'movie' }])
  expect(saved.get('tandem.telemetry.queue')).toBe(`[{"k":"play","at":${base},"t":"movie"}]`)
  expect(saved.get('tandem.telemetry.install')).toBe(first.installId)

  online = true
  const secondBatches: TelemetryBatch[] = []
  const second = new Telemetry({
    storage: memoryStorage(saved).storage,
    version: '0.4.2',
    device: () => Promise.resolve(device),
    send: (batch) => {
      secondBatches.push(batch)
      return Promise.resolve(true)
    },
  })
  expect(second.installId).toBe(first.installId)
  await second.flush()
  expect(secondBatches).toHaveLength(1)
  expect(secondBatches[0]?.events).toEqual([{ k: 'play', at: base, t: 'movie' }])
  expect(saved.get('tandem.telemetry.queue')).toBe('[]')
})

test('the queue keeps the newest 200 events and sends 100 at a time, oldest first', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(base)
  let online = false
  const batches: TelemetryBatch[] = []
  const { telemetry, saved } = harness({
    send: (batch) => {
      batches.push(batch)
      return Promise.resolve(online)
    },
  })

  for (let index = 0; index < 250; index += 1) {
    vi.setSystemTime(base + index * 300_000)
    telemetry.appForeground()
  }
  await settle()
  expect(JSON.parse(saved.get('tandem.telemetry.queue') ?? '[]')).toHaveLength(200)

  online = true
  batches.length = 0
  vi.setSystemTime(base + 250 * 300_000 + 600_000)
  await telemetry.flush()
  expect(batches.map((batch) => batch.events.length)).toEqual([100, 100])
  expect(batches[0]?.events[0]).toEqual({ k: 'open', at: base + 50 * 300_000 })
  expect(batches[1]?.events[99]).toEqual({ k: 'open', at: base + 249 * 300_000 })
  expect(saved.get('tandem.telemetry.queue')).toBe('[]')
})

test('roughly a minute of real playback becomes one watch event of whole seconds', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(base)
  const { telemetry, batches } = harness()

  telemetry.playerTick(true)
  for (let ms = 500; ms <= 60_000; ms += 500) {
    vi.advanceTimersByTime(500)
    telemetry.playerTick(true)
  }
  await telemetry.flush()
  expect(batches[0]?.events).toEqual([{ k: 'watch', s: 60, at: base + 60_000 }])

  telemetry.playerTick(false)
  vi.setSystemTime(base + 600_000)
  telemetry.playerTick(true)
  vi.advanceTimersByTime(500)
  telemetry.playerTick(true)
  telemetry.playerTick(false)
  vi.setSystemTime(base + 700_000)
  telemetry.playerTick(true)
  vi.advanceTimersByTime(5_000)
  telemetry.playerTick(true)
  vi.advanceTimersByTime(500)
  telemetry.playerTick(true)
  await telemetry.flush()
  expect(batches).toHaveLength(1)
})

test('a room counts one session from live to end, across a reconnect', async () => {
  vi.useFakeTimers()
  const { telemetry, batches } = harness()

  vi.setSystemTime(base)
  telemetry.room('connecting', 'host')
  telemetry.room('live', 'host')
  await telemetry.flush()
  expect(batches[0]?.events).toEqual([{ k: 'room', at: base, r: 'host' }])

  vi.setSystemTime(base + 30_000)
  telemetry.room('reconnecting', 'host')
  vi.setSystemTime(base + 31_000)
  telemetry.room('live', 'host')
  await telemetry.flush()
  expect(batches).toHaveLength(1)

  vi.setSystemTime(base + 120_000)
  telemetry.room('ended')
  await telemetry.flush()
  expect(batches[1]?.events).toEqual([{ k: 'room-end', s: 120, at: base + 120_000, r: 'host' }])

  vi.setSystemTime(base + 200_000)
  telemetry.room('live', 'guest')
  vi.setSystemTime(base + 245_000)
  telemetry.room('error')
  await telemetry.flush()
  expect(batches[2]?.events).toEqual([{ k: 'room', at: base + 200_000, r: 'guest' }])
  expect(batches[3]?.events).toEqual([{ k: 'room-end', s: 45, at: base + 245_000, r: 'guest' }])
})

test('an unknown phase and a foreign role are ignored rather than sent', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(base)
  const { telemetry, batches } = harness()

  telemetry.room('paused' as unknown as RoomPhase)
  telemetry.room('live', 'nobody' as unknown as RoomRole)
  await telemetry.flush()
  expect(batches).toHaveLength(1)
  expect(batches[0]?.events).toEqual([{ k: 'room', at: base }])
})

test('a failed send backs off, keeps the queue, and a background flush still tries', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(base)
  const batches: TelemetryBatch[] = []
  let attempts = 0
  const { telemetry } = harness({
    send: (batch) => {
      attempts += 1
      batches.push(batch)
      return Promise.resolve(false)
    },
  })

  telemetry.play('movie')
  await telemetry.flush()
  expect(attempts).toBe(1)

  telemetry.watched('movie')
  await settle()
  expect(attempts).toBe(1)

  vi.setSystemTime(base + 15_000)
  telemetry.play('series')
  await telemetry.flush()
  expect(attempts).toBe(2)
  expect(batches[1]?.events.map((event) => event.k)).toEqual(['play', 'watched', 'play'])

  vi.setSystemTime(base + 16_000)
  telemetry.appBackground()
  await telemetry.flush()
  expect(attempts).toBe(3)
})

test('one send is in flight at a time and a second event waits for it', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(base)
  let release: (sent: boolean) => void = () => undefined
  let attempts = 0
  const { telemetry, saved } = harness({
    send: () => {
      attempts += 1
      return new Promise<boolean>((resolve) => {
        release = resolve
      })
    },
  })

  telemetry.play('movie')
  await settle()
  expect(attempts).toBe(1)

  telemetry.play('series')
  await settle()
  expect(attempts).toBe(1)

  release(false)
  await telemetry.flush()
  expect(attempts).toBe(1)
  expect(JSON.parse(saved.get('tandem.telemetry.queue') ?? '[]')).toHaveLength(2)
})

test('a send that throws is a failed batch, not an exception from the caller', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(base)
  const { telemetry, saved } = harness({
    send: () => {
      throw new Error('boom')
    },
  })

  expect(() => telemetry.play('movie')).not.toThrow()
  await telemetry.flush()
  expect(JSON.parse(saved.get('tandem.telemetry.queue') ?? '[]')).toHaveLength(1)
})

test('device collection is retried after a failure and cached once it succeeds', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(base)
  let calls = 0
  const batches: TelemetryBatch[] = []
  const { telemetry } = harness({
    device: () => {
      calls += 1
      if (calls === 1) return Promise.reject(new Error('no adapter'))
      return Promise.resolve(device)
    },
    send: (batch) => {
      batches.push(batch)
      return Promise.resolve(true)
    },
  })

  telemetry.play('movie')
  await telemetry.flush()
  expect(calls).toBe(1)
  expect(batches).toHaveLength(0)

  vi.setSystemTime(base + 15_000)
  telemetry.watched('movie')
  await telemetry.flush()
  expect(calls).toBe(2)
  expect(batches[0]?.events.map((event) => event.k)).toEqual(['play', 'watched'])

  vi.setSystemTime(base + 30_000)
  telemetry.play('movie')
  await telemetry.flush()
  expect(calls).toBe(2)
  expect(batches).toHaveLength(2)
})

test('a storage that throws leaves telemetry running and still sending', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(base)
  const batches: TelemetryBatch[] = []
  const storage: TelemetryStorage = {
    getItem: () => {
      throw new Error('blocked')
    },
    setItem: () => {
      throw new Error('quota')
    },
  }
  const telemetry = new Telemetry({
    storage,
    version: '0.4.2',
    device: () => Promise.resolve(device),
    send: (batch) => {
      batches.push(batch)
      return Promise.resolve(true)
    },
  })

  expect(telemetry.installId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  telemetry.play('movie')
  await telemetry.flush()
  expect(batches[0]?.events).toEqual([{ k: 'play', at: base, t: 'movie' }])
})

test('a corrupt stored queue is ignored and a restored one is sanitized', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(base)

  const corrupt = harness({ saved: new Map([['tandem.telemetry.queue', 'not json']]) })
  await corrupt.telemetry.flush()
  expect(corrupt.batches).toHaveLength(0)

  const restored = harness({
    saved: new Map([
      ['tandem.telemetry.queue', JSON.stringify([
        { k: 'open' },
        { k: 'private-title', at: 1 },
        { k: 'play', t: 'secret', at: 2, r: 'host', s: 100 },
        { k: 'OPEN', at: 5 },
        { at: 6 },
        { k: 'play', at: 7, t: 'Movie!', r: 'nobody' },
      ])],
    ]),
  })
  await restored.telemetry.flush()
  expect(restored.batches[0]?.events).toEqual([
    { k: 'play', at: 2 },
    { k: 'open', at: 5 },
    { k: 'play', at: 7, t: 'movie' },
  ])
})

test('the Android-compatible batch shape matches the shared fixture', async () => {
  const saved = new Map<string, string>([
    ['tandem.telemetry.install', fixture.install],
    ['tandem.telemetry.queue', JSON.stringify(fixture.queue)],
  ])
  const batches: TelemetryBatch[] = []
  const telemetry = new Telemetry({
    storage: memoryStorage(saved).storage,
    version: fixture.version,
    device: () => Promise.resolve(fixture.deviceInput),
    send: (batch) => {
      batches.push(batch)
      return Promise.resolve(true)
    },
  })

  expect(telemetry.installId).toBe(fixture.install)
  await telemetry.flush()
  expect(batches).toEqual([fixture.batch])
  expect(saved.get('tandem.telemetry.queue')).toBe('[]')
  expect(saved.get('tandem.telemetry.install')).toBe(fixture.install)
})

test('watch seconds use elapsed time even when the desktop wall clock changes', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(base)
  const { telemetry, batches } = harness()
  telemetry.playerTick(true)
  for (let tick = 1; tick <= 120; tick++) {
    if (tick === 61) vi.setSystemTime(base - 3_600_000)
    vi.advanceTimersByTime(500)
    telemetry.playerTick(true)
  }
  await telemetry.flush()
  expect(batches[0]?.events).toEqual([{ k: 'watch', s: 60, at: base - 3_570_000 }])
})

test('web platform option reports platform web in every batch envelope', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(base)
  const { storage } = memoryStorage()
  const batches: TelemetryBatch[] = []
  const telemetry = new Telemetry({
    storage,
    version: '0.1.3',
    platform: 'web',
    device: () => Promise.resolve({ os: 'iOS 18', abi: 'webkit', w: 390, h: 844, dpi: 288, l: 'en' }),
    send: (batch) => {
      batches.push(batch)
      return Promise.resolve(true)
    },
  })

  telemetry.appForeground()
  await telemetry.flush()
  expect(batches).toHaveLength(1)
  expect(batches[0]).toMatchObject({
    v: '0.1.3',
    platform: 'web',
    device: { os: 'iOS 18', abi: 'webkit', w: 390, h: 844, dpi: 288, l: 'en' },
    events: [{ k: 'open', at: base }],
  })
  expect(batches[0]?.device.gpu).toBeUndefined()
})
