import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { subtitleFailure } from '../../core/playback/subtitles'
import type { VideoTrack } from '../../core/playback/video'
import { TrackSheet } from './TrackSheet'

const english: VideoTrack = { id: '2', kind: 'subtitle', label: 'English · OpenSubtitles', language: 'en', selected: true }
const spanish: VideoTrack = { id: 'external:es', kind: 'subtitle', label: 'Spanish · OpenSubtitles', language: 'es', selected: false }

function rows(tracks: VideoTrack[]) {
  const html = renderToStaticMarkup(<TrackSheet kind="subtitle" tracks={tracks} onSelect={() => {}} onClose={() => {}} />)
  return html.split('<li>').slice(1).map((row) => row.split('</li>')[0])
}

const pressed = (row: string) => /aria-pressed="(true|false)"/.exec(row)?.[1]

test('Off comes first, then every subtitle: the ones the player has and the ones it has not loaded', () => {
  const [off, loaded, offered] = rows([english, spanish])
  expect(off).toContain('Off')
  expect(off).toContain('No subtitles')
  expect(pressed(off ?? '')).toBe('false')
  expect(loaded).toContain('English')
  expect(loaded).toContain('OpenSubtitles')
  expect(pressed(loaded ?? '')).toBe('true')
  expect(offered).toContain('Spanish')
  expect(offered).toContain('OpenSubtitles')
  expect(pressed(offered ?? '')).toBe('false')
})

test('Off is the selection while no subtitle is, or none is loaded yet', () => {
  const [off, offered] = rows([{ ...spanish, selected: false }])
  expect(pressed(off ?? '')).toBe('true')
  expect(pressed(offered ?? '')).toBe('false')
  expect(rows([])[0]).toContain('Off')
})

test('a row says it is loading and gets no check mark until the subtitle is in', () => {
  const [off, loaded, loading] = rows([english, { ...spanish, loading: true }])
  expect(pressed(off ?? '')).toBe('false')
  expect(pressed(loaded ?? '')).toBe('true')
  expect(loading).toContain('aria-busy="true"')
  expect(loading).toContain('track-loading')
  expect(loading).not.toContain('track-check')
  expect(pressed(loading ?? '')).toBe('false')
  // A row that is not loading says nothing about being busy.
  expect(loaded).not.toContain('aria-busy')
})

test('a subtitle that could not load says so where its language was, and stays a pick', () => {
  const [off, loaded, failed] = rows([english, { ...spanish, error: subtitleFailure }])
  expect(pressed(off ?? '')).toBe('false')
  expect(pressed(loaded ?? '')).toBe('true')
  expect(failed).toContain('Subtitle could not load.')
  expect(failed).not.toContain('OpenSubtitles')
  expect(failed).toContain('<button type="button" class="track-row"')
  expect(pressed(failed ?? '')).toBe('false')
})
