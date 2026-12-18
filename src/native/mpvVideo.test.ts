import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { subtitleFailure } from '../core/playback/subtitles'
import type { VideoController, VideoSubtitle, VideoTrack } from '../core/playback/video'
import { createMpvVideo } from './mpvVideo'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'main' }) }))

const call = vi.mocked(invoke)

const english: VideoSubtitle = {
  id: 'https://subs.example/en.srt', url: 'https://subs.example/en.srt', label: 'English · OpenSubtitles', language: 'en',
}
const spanish: VideoSubtitle = {
  id: 'https://subs.example/es.srt', url: 'https://subs.example/es.srt', label: 'Spanish · OpenSubtitles', language: 'es',
}
const subtitles = [english, spanish]

const audio: VideoTrack = { id: '1', kind: 'audio', label: 'English', language: 'en', selected: true }
const german: VideoTrack = { id: '2', kind: 'subtitle', label: 'German', language: 'de', selected: true }
const spanishFile: VideoTrack = {
  id: '3', kind: 'subtitle', label: 'Spanish · OpenSubtitles', language: 'es', selected: true, url: spanish.url,
}

const controllers: VideoController[] = []
const settle = () => new Promise<void>((resolve) => { setTimeout(resolve, 0) })
const selected = (controller: VideoController) => controller.getState().tracks.filter((track) => track.selected && track.kind === 'subtitle').map((track) => track.id)
const row = (controller: VideoController, subtitle: VideoSubtitle) =>
  controller.getState().tracks.find((track) => track.id === `external:${subtitle.id}`)
const picks = (...names: string[]) => call.mock.calls.filter(([name]) => names.includes(name))

/** What the core reports on each poll: a film that is playing. */
const poll = (tracks: unknown[]) => ({
  ready: true, frame: true, playing: true, buffering: false, ended: false,
  position: 10, duration: 100, buffered: [], volume: 1, muted: false, tracks, delayed: false,
})

/** A player over a fake bridge. `add` answers each `mpv_add_subtitle`. */
async function opened(tracks: () => unknown[], add: (subtitle: VideoSubtitle) => unknown = () => undefined) {
  call.mockImplementation((name: string, args?: unknown) => Promise.resolve(
    name === 'mpv_state' ? poll(tracks())
      : name === 'mpv_add_subtitle' ? add((args as { subtitle: VideoSubtitle }).subtitle)
        : undefined))
  const controller = createMpvVideo()
  controllers.push(controller)
  await controller.load({ url: 'https://media.example/movie.mkv', subtitles })
  await settle()
  return controller
}

beforeEach(() => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
  call.mockReset()
})

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.close()
  vi.unstubAllGlobals()
})

describe('the mpv subtitle sheet', () => {
  test('lists every addon subtitle beside the tracks mpv has, and loads none of them up front', async () => {
    const controller = await opened(() => [audio, german])

    expect(controller.getState().tracks).toEqual([
      audio,
      german,
      { id: `external:${english.id}`, kind: 'subtitle', label: 'English · OpenSubtitles', language: 'en', selected: false },
      { id: `external:${spanish.id}`, kind: 'subtitle', label: 'Spanish · OpenSubtitles', language: 'es', selected: false },
    ])
    expect(selected(controller)).toEqual(['2'])
    expect(call.mock.calls.map(([name]) => name).filter((name) => name !== 'mpv_state'))
      .toEqual(['mpv_init', 'mpv_set_volume', 'mpv_set_muted', 'mpv_load'])
    expect(call).toHaveBeenCalledWith('mpv_load', {
      request: { url: 'https://media.example/movie.mkv', headers: {}, autoplay: true, position: null, subtitles },
    })
  })

  test('adds only the subtitle that was picked, and selects it once it is in', async () => {
    let tracks = [audio, german]
    let finish: ((track: VideoTrack) => void) | undefined
    const controller = await opened(() => tracks, () => new Promise<VideoTrack>((resolve) => { finish = resolve }))

    controller.selectTrack('subtitle', `external:${spanish.id}`)
    expect(picks('mpv_add_subtitle')).toEqual([['mpv_add_subtitle', { subtitle: spanish }]])
    // While it downloads the row says so, and the track already chosen stays chosen.
    expect(row(controller, spanish)).toMatchObject({ loading: true, selected: false })
    expect(selected(controller)).toEqual(['2'])

    tracks = [audio, { ...german, selected: false }, spanishFile]
    finish?.(spanishFile)
    await settle()
    expect(controller.getState().tracks.map((track) => track.id)).toEqual(['1', '2', '3', `external:${english.id}`])
    expect(selected(controller)).toEqual(['3'])
    // The core selected the track with the add: no second command follows.
    expect(picks('mpv_select_track')).toEqual([])
  })

  test('a subtitle that could not load says so on its row and leaves the selection alone', async () => {
    const controller = await opened(() => [audio, german], () => Promise.reject(new Error('The subtitle did not load.')))

    controller.selectTrack('subtitle', `external:${spanish.id}`)
    await settle()
    expect(row(controller, spanish)).toEqual({
      id: `external:${spanish.id}`, kind: 'subtitle', label: 'Spanish · OpenSubtitles', language: 'es',
      selected: false, error: subtitleFailure,
    })
    expect(selected(controller)).toEqual(['2'])
    // A subtitle is not the film: nothing failed as far as playback is concerned.
    expect(controller.getState().error).toBeUndefined()

    // Picking it again is another attempt, which starts without the sentence.
    controller.selectTrack('subtitle', `external:${spanish.id}`)
    expect(row(controller, spanish)).toMatchObject({ loading: true })
    expect(row(controller, spanish)?.error).toBeUndefined()
    await settle()
    expect(row(controller, spanish)?.error).toBe(subtitleFailure)

    // Any other pick is a new decision and clears what was said.
    controller.selectTrack('subtitle', '2')
    expect(row(controller, spanish)?.error).toBeUndefined()
    await settle()
    expect(picks('mpv_select_track')).toEqual([['mpv_select_track', { kind: 'subtitle', id: '2' }]])
  })

  test('a subtitle mpv already has is one row, and it switches at once', async () => {
    const controller = await opened(() => [audio, german, { ...spanishFile, selected: false }])

    expect(controller.getState().tracks.map((track) => track.id)).toEqual(['1', '2', '3', `external:${english.id}`])
    controller.selectTrack('subtitle', '3')
    expect(picks('mpv_add_subtitle')).toEqual([])
    expect(selected(controller)).toEqual(['3'])
  })

  test('a download that answers after the stream has changed is dropped', async () => {
    let finish: ((track: VideoTrack) => void) | undefined
    const controller = await opened(() => [audio, german], () => new Promise<VideoTrack>((resolve) => { finish = resolve }))

    controller.selectTrack('subtitle', `external:${spanish.id}`)
    await controller.load({ url: 'https://media.example/other.mkv', subtitles: [english] })
    await settle()
    finish?.(spanishFile)
    await settle()

    expect(controller.getState().tracks.map((track) => track.id)).toEqual(['1', '2', `external:${english.id}`])
    expect(selected(controller)).toEqual(['2'])
  })
})
