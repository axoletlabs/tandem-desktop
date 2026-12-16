import { expect, test } from 'vitest'
import type { Episode } from '../../core/models/stremio'
import type { ContinueItem } from '../../core/library/stremioLibrary'
import { defaultEpisode, episodeLabel, openingSeason, resumeEntry, seasonEpisodes } from './episodeHelpers'

function episode(season: number, number: number, id = `${season}:${number}`): Episode {
  return { id, title: `Episode ${number}`, season, episode: number, overview: null, thumbnail: null, released: null }
}

function progress(season: number, number: number, at: number, options: { positionMs?: number; mediaId?: string; id?: string } = {}): ContinueItem {
  const mediaId = options.mediaId ?? 'tt1'
  return {
    item: { id: mediaId, type: 'series', name: 'Series', poster: null, videos: [] },
    episode: episode(season, number, options.id ?? `${mediaId}:${season}:${number}`),
    positionMs: options.positionMs ?? 60_000,
    durationMs: 3_600_000,
    at,
  }
}

const first = episode(1, 1, 'tt1:1:1')
const second = episode(1, 2, 'tt1:1:2')
const third = episode(1, 3, 'tt1:1:3')
const season = [first, second, third]

test('a season lists its episodes in episode order', () => {
  const listed = seasonEpisodes([episode(2, 1), episode(1, 3), episode(1, 1), episode(1, 2), episode(2, 2)], 1)
  expect(listed.map(({ episode: number }) => number)).toEqual([1, 2, 3])
  expect(episodeLabel(second)).toBe('S1 E2')
})

test('the series opens on the season with the newest unfinished episode, else its first regular one', () => {
  expect(openingSeason([1, 2, 3], 'tt1', [progress(3, 2, 10), progress(2, 4, 30)])).toBe(2)
  // A finished episode does not pull the opening to its season.
  expect(openingSeason([1, 2], 'tt1', [progress(2, 1, 10, { positionMs: 3_500_000 })])).toBe(1)
  expect(openingSeason([0, 1, 2], 'tt1', [])).toBe(1)
  expect(openingSeason([2, 3], 'tt1', [])).toBe(2)
  expect(openingSeason([], 'tt1', [])).toBeUndefined()
})

test('Play on an unselected series resumes the newest unfinished episode of the season', () => {
  expect(defaultEpisode(season, 'tt1', new Set(), [progress(1, 2, 10), progress(1, 1, 5)])).toBe(second)
  // An id from another catalogue still matches by season and number.
  expect(defaultEpisode(season, 'tt1', new Set(), [progress(1, 3, 10, { id: 'other:1:3' })])).toBe(third)
})

test('other seasons and other titles never choose the episode', () => {
  const watched = new Set(['tt1|S1E1'])
  expect(defaultEpisode(season, 'tt1', watched, [progress(2, 1, 10)])).toBe(second)
  expect(defaultEpisode(season, 'tt1', watched, [progress(1, 3, 10, { mediaId: 'tt2' })])).toBe(second)
})

test('with nothing in progress Play starts at the first episode not marked watched', () => {
  expect(defaultEpisode(season, 'tt1', new Set(['tt1|S1E1', 'tt1|S1E2']), [])).toBe(third)
  // A fully watched season starts again from its first episode.
  expect(defaultEpisode([first, second], 'tt1', new Set(['tt1|S1E1', 'tt1|S1E2']), [])).toBe(first)
  expect(defaultEpisode([], 'tt1', new Set(), [])).toBeUndefined()
})

test('Resume is offered only for the episode that is about to play', () => {
  const entry = progress(1, 2, 10)
  expect(resumeEntry([entry], 'tt1', second)).toBe(entry)
  expect(resumeEntry([entry], 'tt1', first)).toBeUndefined()
  expect(resumeEntry([entry], 'tt1', null)).toBeUndefined()
  expect(resumeEntry([progress(1, 2, 10, { positionMs: 3_500_000 })], 'tt1', second)).toBeUndefined()
})
