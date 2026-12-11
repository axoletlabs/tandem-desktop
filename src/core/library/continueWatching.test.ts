import { describe, expect, it } from 'vitest'

import type { Episode } from '../models/stremio'
import {
  continueFraction,
  continueWatchingSnapshot,
  progressKey,
} from './stremioLibrary'
import type { ContinueItem, MediaItem } from './stremioLibrary'

const episode = (mediaId: string, season: number, number: number): Episode => ({
  id: `${mediaId}:${season}:${number}`,
  title: `Episode ${number}`,
  season,
  episode: number,
  overview: null,
  thumbnail: null,
  released: null,
})

const series: MediaItem = { id: 'tt1', name: 'Series', type: 'series', poster: null, videos: [] }
const movieItem: MediaItem = { id: 'tt2', name: 'Movie', type: 'movie', poster: null, videos: [] }

const first: ContinueItem = {
  item: series,
  episode: episode('tt1', 1, 1),
  positionMs: 40_000,
  durationMs: 100_000,
  at: 1,
}
const latest: ContinueItem = {
  item: series,
  episode: episode('tt1', 2, 1),
  positionMs: 30_000,
  durationMs: 100_000,
  at: 3,
}
const movie: ContinueItem = {
  item: movieItem,
  episode: null,
  positionMs: 20_000,
  durationMs: 100_000,
  at: 2,
}

function keyOf(entry: ContinueItem): string {
  return progressKey(entry.item.id, entry.episode)
}

describe('continue watching', () => {
  it('newestEpisodeWinsEvenForExistingUnsortedProgress', () => {
    const snapshot = continueWatchingSnapshot([first, latest, movie], new Set(), 12)

    expect(snapshot.rail).toEqual([latest, movie])
    expect(snapshot.entriesByTitle.get(series.id)).toEqual(latest)
    expect(snapshot.inProgressIds).toEqual(new Set([series.id, movieItem.id]))
    expect(continueFraction(latest)).toBe(0.3)
  })

  it('removingTheSeriesCardDoesNotRevealAnOlderEpisode', () => {
    const snapshot = continueWatchingSnapshot(
      [first, movie, latest],
      new Set([keyOf(latest)]),
      12,
    )

    expect(snapshot.rail).toEqual([movie])
    expect(snapshot.entriesByTitle.has(series.id)).toBe(false)
  })

  it('detailsCanContinueATitleBeyondTheRailLimit', () => {
    const snapshot = continueWatchingSnapshot([first, latest, movie], new Set(), 1)

    expect(snapshot.rail).toEqual([latest])
    expect(snapshot.entriesByTitle.get(movieItem.id)).toEqual(movie)
  })

  it('dropsFinishedTitlesAndClampsTheRail', () => {
    const finished: ContinueItem = {
      item: { ...movieItem, id: 'tt3' },
      episode: null,
      positionMs: 95_000,
      durationMs: 100_000,
      at: 9,
    }
    const many = Array.from({ length: 15 }, (_, index): ContinueItem => ({
      item: { ...movieItem, id: `tt${index + 10}` },
      episode: null,
      positionMs: 20_000,
      durationMs: 100_000,
      at: index,
    }))

    const snapshot = continueWatchingSnapshot([finished, ...many], new Set(), 12)

    expect(snapshot.rail).toHaveLength(12)
    expect(snapshot.rail.some((entry) => entry.item.id === 'tt3')).toBe(false)
    expect(snapshot.inProgressIds.has('tt3')).toBe(false)
    expect(snapshot.inProgressIds.size).toBe(15)
    expect(continueFraction(finished)).toBe(0.95)
  })
})
