import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { subtitleFailure } from '../core/playback/subtitles'
import type { VideoController, VideoSubtitle } from '../core/playback/video'
import { createHtmlVideo } from './htmlVideo'

class FakeTrackElement extends EventTarget {
  kind = ''
  label = ''
  srclang = ''
  src = ''
  track = Object.assign(new EventTarget(), { mode: 'disabled', activeCues: [] })
  remove = vi.fn()
}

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
  appended: FakeTrackElement[] = []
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

  append(element: unknown) {
    this.appended.push(element as FakeTrackElement)
  }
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

describe('createHtmlVideo addon subtitles', () => {
  const srt = (line: string) => `1\n00:00:00,000 --> 00:00:30,000\n${line}\n`
  const english: VideoSubtitle = {
    id: 'https://subs.example/en.srt', url: 'https://subs.example/en.srt', label: 'English · OpenSubtitles', language: 'en',
  }
  const spanish: VideoSubtitle = {
    id: 'https://subs.example/es.srt', url: 'https://subs.example/es.srt', label: 'Spanish · OpenSubtitles', language: 'es',
  }
  // The addon's Dutch file is missing: its address answers 404.
  const dutch: VideoSubtitle = {
    id: 'https://subs.example/nl.srt', url: 'https://subs.example/nl.srt', label: 'Dutch · OpenSubtitles', language: 'nl',
  }
  const files: Record<string, string> = { [english.url]: srt('A quiet morning in the forest.'), [spanish.url]: srt('Una mañana tranquila.') }
  const flush = () => new Promise<void>((resolve) => { setTimeout(resolve, 0) })
  const row = (controller: VideoController, subtitle: VideoSubtitle) =>
    controller.getState().tracks.find((track) => track.id === `external:${subtitle.id}`)
  const selected = (controller: VideoController) =>
    controller.getState().tracks.filter((track) => track.selected).map((track) => track.id)

  function player() {
    const fake = new FakeMediaElement()
    const fetcher = vi.fn((url: string) =>
      Promise.resolve(url in files ? new Response(files[url]) : new Response(null, { status: 404 })))
    const controller = createHtmlVideo(fake as unknown as HTMLVideoElement, { fetcher })
    return { fake, fetcher, controller }
  }

  beforeEach(() => {
    vi.stubGlobal('HTMLMediaElement', { HAVE_METADATA: 1 })
    vi.stubGlobal('document', { createElement: () => new FakeTrackElement() })
  })

  test('lists every addon subtitle and shows the one picked once its file is in', async () => {
    const { fake, fetcher, controller } = player()
    await controller.load({ url: 'https://cdn.example/movie.mp4', subtitles: [english, spanish] })

    expect(controller.getState().tracks).toEqual([
      { ...english, id: `external:${english.id}`, kind: 'subtitle', selected: false },
      { ...spanish, id: `external:${spanish.id}`, kind: 'subtitle', selected: false },
    ])
    expect(fetcher).not.toHaveBeenCalled()

    controller.selectTrack('subtitle', `external:${english.id}`)
    expect(row(controller, english)).toMatchObject({ loading: true, selected: false })
    await flush()
    expect(row(controller, english)?.selected).toBe(true)
    expect(row(controller, english)).not.toHaveProperty('loading')
    expect(selected(controller)).toEqual([`external:${english.id}`])
    expect(fake.appended).toHaveLength(1)
    expect(fake.appended[0].track.mode).toBe('hidden')

    controller.selectTrack('subtitle', `external:${spanish.id}`)
    await flush()
    expect(selected(controller)).toEqual([`external:${spanish.id}`])
    // The new file replaced the old one, and the player was asked for each address once.
    expect(fake.appended[0].remove).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([english.url, spanish.url])
    controller.close()
  })

  test('a subtitle that could not load says so and keeps the captions already on screen', async () => {
    const { fake, controller } = player()
    await controller.load({ url: 'https://cdn.example/movie.mp4', subtitles: [english, dutch] })
    controller.selectTrack('subtitle', `external:${english.id}`)
    await flush()
    expect(selected(controller)).toEqual([`external:${english.id}`])

    controller.selectTrack('subtitle', `external:${dutch.id}`)
    // While it downloads, and after it fails, the English captions are still the ones on screen.
    expect(row(controller, english)?.selected).toBe(true)
    await flush()
    expect(row(controller, dutch)).toMatchObject({ selected: false, error: subtitleFailure })
    expect(row(controller, dutch)).not.toHaveProperty('loading')
    expect(selected(controller)).toEqual([`external:${english.id}`])
    expect(fake.appended).toHaveLength(1)
    expect(fake.appended[0].remove).not.toHaveBeenCalled()

    // Picking it again is another attempt, and Off is still Off.
    controller.selectTrack('subtitle', `external:${dutch.id}`)
    expect(row(controller, dutch)).toMatchObject({ loading: true })
    expect(row(controller, dutch)?.error).toBeUndefined()
    controller.selectTrack('subtitle', null)
    expect(selected(controller)).toEqual([])
    expect(fake.appended[0].remove).toHaveBeenCalledOnce()
    // A download someone backed out of is not a failure.
    await flush()
    expect(row(controller, dutch)?.error).toBeUndefined()
    controller.close()
  })
})
