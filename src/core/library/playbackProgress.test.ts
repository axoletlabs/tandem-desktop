import { expect, test } from 'vitest'
import { completion } from '../../../tests/parity/library.json'
import { initialVideoState } from '../playback/video'
import { playbackCheckpoints, playbackFinished } from './playbackProgress'

const playing = { ...initialVideoState, ready: true, playing: true, buffering: false, position: 100, duration: 7200 }

test.each(completion)('Android completion at $positionMs of $durationMs ms, ended=$ended', ({
  positionMs, durationMs, ended, watched,
}) => {
  const view = { ...playing, position: positionMs / 1000, duration: durationMs / 1000, ended }
  expect(playbackFinished(view)).toBe(watched)
  expect(playbackCheckpoints()(view, true)?.finished ?? false).toBe(watched)
})

test('an unfinished title saves locally every eight seconds and pushes after a minute', () => {
  const save = playbackCheckpoints()
  expect(save({ ...playing, position: 0 }, false, 0)).toBeUndefined()
  expect(save(playing, false, 0)).toMatchObject({ sync: true, positionMs: 100000 })
  expect(save({ ...playing, position: 106 }, false, 6000)).toBeUndefined()
  expect(save({ ...playing, position: 108 }, false, 8000)).toMatchObject({ sync: false })
  expect(save({ ...playing, position: 152 }, false, 52000)).toMatchObject({ sync: false })
  expect(save({ ...playing, position: 160 }, false, 60000)).toMatchObject({ sync: true })
})

test('pause and close flush a local save exactly once, buffering does not', () => {
  for (const closing of [false, true]) {
    const save = playbackCheckpoints()
    save(playing, false, 0)
    const next = { ...playing, position: 108 }
    expect(save(next, false, 8000)?.sync).toBe(false)
    expect(save({ ...next, playing: false, buffering: true }, false, 8100)).toBeUndefined()
    const paused = { ...next, playing: false }
    expect(save(closing ? next : paused, closing, 8200)?.sync).toBe(true)
    expect(save(paused, true, 8300)).toBeUndefined()
  }
})

test('crossing the finish window bypasses throttling without repeating the watched push', () => {
  const save = playbackCheckpoints()
  save({ ...playing, position: 7179.9 }, false, 0)
  expect(save({ ...playing, position: 7180 }, false, 100)).toMatchObject({ sync: true, finished: true })
  expect(save({ ...playing, ended: true }, true, 20100)).toBeUndefined()
})
