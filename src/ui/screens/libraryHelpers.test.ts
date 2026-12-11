import { describe, expect, it } from 'vitest'
import type { MediaItem } from '../../core/library/stremioLibrary'
import {
  emptyFilterMessage,
  filterAndSortLibrary,
  isLibraryItemWatched,
  librarySubtitle,
} from './libraryHelpers'

function title(id: string, name: string, type: MediaItem['type'] = 'movie'): MediaItem {
  return { id, name, type, poster: null, videos: [] }
}

const MOVIE_ONE = title('tt1', 'Arrival')
const MOVIE_TWO = title('tt2', 'blade runner')
const SERIES_ONE = title('tt3', 'The Bear', 'series')

const LIBRARY = [MOVIE_ONE, SERIES_ONE, MOVIE_TWO]

describe('isLibraryItemWatched', () => {
  it('reads the film mark for a movie', () => {
    const watched = new Set(['tt1|movie'])
    expect(isLibraryItemWatched(MOVIE_ONE, watched)).toBe(true)
    expect(isLibraryItemWatched(MOVIE_TWO, watched)).toBe(false)
  })

  it('reads any episode mark for a series', () => {
    expect(isLibraryItemWatched(SERIES_ONE, new Set(['tt3|S1E2']))).toBe(true)
    expect(isLibraryItemWatched(SERIES_ONE, new Set(['tt30|S1E2']))).toBe(false)
    expect(isLibraryItemWatched(SERIES_ONE, new Set())).toBe(false)
  })

  it('matches any watched key under the title id, never a neighbouring id', () => {
    expect(isLibraryItemWatched(SERIES_ONE, new Set(['tt3|movie']))).toBe(true)
    expect(isLibraryItemWatched(MOVIE_ONE, new Set(['tt1|S1E1']))).toBe(false)
  })
})

describe('filterAndSortLibrary', () => {
  it('keeps the stored order for recent', () => {
    expect(filterAndSortLibrary(LIBRARY, new Set(), 'all', 'recent')).toEqual(LIBRARY)
  })

  it('sorts titles case-insensitively without mutating the shelf', () => {
    const source = [...LIBRARY]
    const sorted = filterAndSortLibrary(source, new Set(), 'all', 'title')
    expect(sorted.map((item) => item.name)).toEqual(['Arrival', 'blade runner', 'The Bear'])
    expect(source).toEqual(LIBRARY)
  })

  it('treats every non-series type as a movie and series as a series', () => {
    expect(filterAndSortLibrary(LIBRARY, new Set(), 'movies', 'recent').map((item) => item.id))
      .toEqual(['tt1', 'tt2'])
    expect(filterAndSortLibrary(LIBRARY, new Set(), 'series', 'recent').map((item) => item.id))
      .toEqual(['tt3'])
  })

  it('narrows to watched titles, films and episodes alike', () => {
    const watched = new Set(['tt1|movie', 'tt3|S2E1'])
    expect(filterAndSortLibrary(LIBRARY, watched, 'watched', 'recent').map((item) => item.id))
      .toEqual(['tt1', 'tt3'])
    expect(filterAndSortLibrary(LIBRARY, new Set(), 'watched', 'recent')).toEqual([])
  })
})

describe('librarySubtitle', () => {
  it('names the source when the shelf is empty', () => {
    expect(librarySubtitle([], true)).toBe('Your Stremio library')
    expect(librarySubtitle([], false)).toBe('Saved on this device')
  })

  it('counts movies and series with sensible plurals', () => {
    expect(librarySubtitle([MOVIE_ONE], true)).toBe('1 movie')
    expect(librarySubtitle([MOVIE_ONE, MOVIE_TWO, SERIES_ONE], true)).toBe('2 movies, 1 series')
    expect(librarySubtitle([SERIES_ONE], false)).toBe('1 series')
  })
})

describe('emptyFilterMessage', () => {
  it('explains every empty filter state', () => {
    expect(emptyFilterMessage('watched')).toBe('Nothing here is marked watched yet.')
    expect(emptyFilterMessage('movies')).toBe('No movies in the library yet.')
    expect(emptyFilterMessage('series')).toBe('No TV shows in the library yet.')
    expect(emptyFilterMessage('all')).toBe('Nothing to show.')
  })
})
