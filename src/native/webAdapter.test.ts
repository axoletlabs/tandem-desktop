import { afterEach, describe, expect, test, vi } from 'vitest'
import type { TelemetryBatch } from '../core/telemetry'
import { browserTorrentEngine, torrentUnavailableMessage } from './browserPrimitives'
import { capabilitiesOf } from './types'
import { isIosDevice, isIosSafariBrowser, isIphoneDevice, isStandaloneDisplayMode } from './webCapabilities'
import { createWebTelemetry, webDeviceFacts } from './webTelemetry'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('web device detection and telemetry', () => {
  test('recognizes iPhone, iPad desktop-mode, and iOS Safari accurately', () => {
    const iphoneSafari = {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
    }
    const ipadDesktopUa = {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    }
    const iphoneChrome = {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
    }
    const desktopChrome = {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      platform: 'Win32',
      maxTouchPoints: 0,
    }

    expect(isIosDevice(iphoneSafari)).toBe(true)
    expect(isIphoneDevice(iphoneSafari)).toBe(true)
    expect(isIosSafariBrowser(iphoneSafari)).toBe(true)

    expect(isIosDevice(ipadDesktopUa)).toBe(true)
    expect(isIphoneDevice(ipadDesktopUa)).toBe(false)
    expect(isIosSafariBrowser(ipadDesktopUa)).toBe(true)

    expect(isIosDevice(iphoneChrome)).toBe(true)
    expect(isIosSafariBrowser(iphoneChrome)).toBe(false)

    expect(isIosDevice(desktopChrome)).toBe(false)
    expect(isIosSafariBrowser(desktopChrome)).toBe(false)
  })

  test('detects standalone display mode via navigator.standalone or matchMedia', () => {
    expect(isStandaloneDisplayMode(undefined, { standalone: true } as Navigator & { standalone?: boolean })).toBe(true)
    expect(isStandaloneDisplayMode(
      { matchMedia: () => ({ matches: true }) as MediaQueryList },
      {} as Navigator & { standalone?: boolean },
    )).toBe(true)
    expect(isStandaloneDisplayMode(
      { matchMedia: () => ({ matches: false }) as MediaQueryList },
      {} as Navigator & { standalone?: boolean },
    )).toBe(false)
  })

  test('webDeviceFacts collects coarse browser facts without GPU', () => {
    const facts = webDeviceFacts(
      {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
        language: 'en-US',
      } as unknown as Navigator,
      { width: 390, height: 844 },
      3,
    )
    expect(facts).toEqual({ os: 'iOS 18', abi: 'webkit', w: 390, h: 844, dpi: 288, l: 'en' })
    expect(facts.gpu).toBeUndefined()
  })

  test('createWebTelemetry sends batches with platform web', async () => {
    const store = new Map<string, string>()
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
    } as unknown as Storage

    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
      language: 'en-GB',
    })
    vi.stubGlobal('screen', { width: 390, height: 844 })
    vi.stubGlobal('devicePixelRatio', 3)

    const sent: TelemetryBatch[] = []
    const fetcher = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      sent.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as TelemetryBatch)
      return Promise.resolve(new Response('{"ok":true}', { status: 200 }))
    }) as unknown as typeof fetch

    const telemetry = createWebTelemetry({ storage, fetcher })
    expect(telemetry).toBeDefined()
    telemetry?.play('movie')
    await telemetry?.flush()

    expect(sent).toHaveLength(1)
    expect(sent[0]?.platform).toBe('web')
    expect(sent[0]?.device).toEqual({ os: 'iOS 18', abi: 'webkit', w: 390, h: 844, dpi: 288, l: 'en' })
    expect(sent[0]?.events[0]).toMatchObject({ k: 'play', t: 'movie' })
  })
})

describe('web adapter safety boundaries', () => {
  test('browserTorrentEngine rejects immediately with a human message', async () => {
    await expect(browserTorrentEngine.start({ infoHash: 'a'.repeat(40) })).rejects.toThrow(torrentUnavailableMessage)
  })

  test('capabilitiesOf handles partial test mocks without crashing', () => {
    expect(capabilitiesOf({ supportsLanRooms: true })).toMatchObject({
      platform: 'desktop',
      torrents: true,
      lanRooms: true,
      hostRooms: true,
    })
    expect(capabilitiesOf({ supportsLanRooms: false })).toMatchObject({
      platform: 'web',
      torrents: false,
      lanRooms: false,
    })
  })
})
