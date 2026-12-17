import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createHtmlVideo } from './htmlVideo'

class FakeMediaElement extends EventTarget {
  src = ''
  poster = ''
  playsInline = false
  disableRemotePlayback = false
  paused = true
  ended = false
  seeking = false
  readyState = 0
  currentTime = 0
  duration = 0
  volume = 1
  muted = false
  playbackRate = 1
  error: MediaError | null = null
  buffered = { length: 0, start: () => 0, end: () => 0 }
  textTracks = Object.assign(new EventTarget(), { length: 0 })
  style = { setProperty: vi.fn() }
  attributes = new Map<string, string>()
  playImpl: () => Promise<void> = () => Promise.resolve()

  canPlayTypeImpl: (type: string) => CanPlayTypeResult = () => ''

  canPlayType(type: string): CanPlayTypeResult {
    return this.canPlayTypeImpl(type)
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }

  removeAttribute(name: string) {
    this.attributes.delete(name)
    if (name === 'src') this.src = ''
  }

  querySelectorAll() {
    return []
  }

  append() {}
  pause() { this.paused = true }
  load() {}
  play() { return this.playImpl() }
}

beforeEach(() => {
  vi.stubGlobal('HTMLMediaElement', { HAVE_METADATA: 1 })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('createHtmlVideo webPolicy', () => {
  test('prefers native HLS on Safari with AirPlay enabled when no custom headers exist', async () => {
    const fake = new FakeMediaElement()
    fake.canPlayTypeImpl = (type) => (type === 'application/vnd.apple.mpegurl' ? 'maybe' : '')
    const controller = createHtmlVideo(fake as unknown as HTMLVideoElement, { webPolicy: true })

    expect(fake.playsInline).toBe(true)
    expect(fake.attributes.get('x-webkit-airplay')).toBe('allow')
    expect(fake.disableRemotePlayback).toBe(false)

    await controller.load({ url: 'https://cdn.example/live/master.m3u8' })
    expect(fake.src).toBe('https://cdn.example/live/master.m3u8')
    expect(controller.getState().nativeHls).toBe(true)
    expect(controller.getState().error).toBeUndefined()
    controller.close()
  })

  test('refuses non-HLS direct sources with custom headers on web instead of blob-downloading', async () => {
    const fake = new FakeMediaElement()
    const fetcher = vi.fn()
    const controller = createHtmlVideo(fake as unknown as HTMLVideoElement, {
      fetcher: fetcher as unknown as typeof fetch,
      webPolicy: true,
    })

    await expect(controller.load({
      url: 'https://cdn.example/movie.mp4',
      headers: { Referer: 'https://cdn.example/' },
    })).rejects.toThrow(/custom headers/i)

    expect(fetcher).not.toHaveBeenCalled()
    expect(controller.getState().error).toContain('custom headers')
    controller.close()
  })

  test.each([3, 4, null])('tries Matroska and reports the format sentence on media error %s', async (code) => {
    vi.stubGlobal('MediaError', {
      MEDIA_ERR_ABORTED: 1,
      MEDIA_ERR_NETWORK: 2,
      MEDIA_ERR_DECODE: 3,
      MEDIA_ERR_SRC_NOT_SUPPORTED: 4,
    })
    vi.stubGlobal('HTMLMediaElement', { HAVE_METADATA: 1 })
    const fake = new FakeMediaElement()
    const controller = createHtmlVideo(fake as unknown as HTMLVideoElement, { webPolicy: true })

    await controller.load({ url: 'https://cdn.example/video.mkv' })
    expect(fake.src).toBe('https://cdn.example/video.mkv')
    expect(controller.getState().error).toBeUndefined()
    fake.error = code === null ? null : { code } as MediaError
    fake.dispatchEvent(new Event('error'))

    expect(controller.getState().error).toBe("This file's format can't play in a browser. Try another source or open Tandem on desktop.")
    controller.close()
  })

  test('marks autoplayBlocked when Safari rejects autoplay with NotAllowedError and clears on play', async () => {
    vi.stubGlobal('HTMLMediaElement', { HAVE_METADATA: 1 })
    const fake = new FakeMediaElement()
    fake.readyState = 2
    fake.duration = 120
    fake.playImpl = () => Promise.reject(new DOMException('Gesture required', 'NotAllowedError'))
    const controller = createHtmlVideo(fake as unknown as HTMLVideoElement, { webPolicy: true })

    await controller.load({ url: 'https://cdn.example/movie.mp4', autoplay: true })
    fake.dispatchEvent(new Event('loadedmetadata'))
    await Promise.resolve()
    await Promise.resolve()

    expect(controller.getState().autoplayBlocked).toBe(true)

    fake.playImpl = () => {
      fake.paused = false
      return Promise.resolve()
    }
    await controller.play()
    expect(controller.getState().autoplayBlocked).toBeUndefined()
    controller.close()
  })
})
