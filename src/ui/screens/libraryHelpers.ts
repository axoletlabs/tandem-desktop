import type { MediaItem } from '../../core/library/stremioLibrary'

/**
 * How the shelf is narrowed. Watched is a filter, not a separate list, exactly as in the
 * Android `LibraryFilter`.
 */
export type LibraryFilter = 'all' | 'movies' | 'series' | 'watched'

/**
 * Shelf order. New titles land at the front of the store, so Recent is the stored order and
 * Title sorts by lowercased name, as `LibrarySort` does in LibraryScreen.kt.
 */
export type LibrarySort = 'recent' | 'title'

/**
 * A library title counts as watched when the film mark or any episode mark is set.
 * Ports `MediaItem.isWatched(watched)` from LibraryScreen.kt.
 */
export function isLibraryItemWatched(item: MediaItem, watched: ReadonlySet<string>): boolean {
  if (item.type === 'series') {
    for (const key of watched) {
      if (key.startsWith(`${item.id}|`)) return true
    }
    return false
  }
  return watched.has(`${item.id}|movie`)
}

/** Ports the filter/sort block of `LibrarySheet`: movies are every non-series type. */
export function filterAndSortLibrary(
  library: readonly MediaItem[],
  watched: ReadonlySet<string>,
  filter: LibraryFilter,
  sort: LibrarySort,
): MediaItem[] {
  const filtered = library.filter((item) => {
    switch (filter) {
      case 'movies':
        return item.type !== 'series'
      case 'series':
        return item.type === 'series'
      case 'watched':
        return isLibraryItemWatched(item, watched)
      default:
        return true
    }
  })
  if (sort === 'recent') return filtered
  return filtered.slice().sort((left, right) => {
    const a = left.name.toLowerCase()
    const b = right.name.toLowerCase()
    return a < b ? -1 : a > b ? 1 : 0
  })
}

/** `subtitle(state)` from LibraryScreen.kt, in the desktop's movies/series wording. */
export function librarySubtitle(library: readonly MediaItem[], connected: boolean): string {
  if (library.length === 0) return connected ? 'Your Stremio library' : 'Saved on this device'
  const movies = library.filter((item) => item.type !== 'series').length
  const series = library.length - movies
  const parts: string[] = []
  if (movies > 0) parts.push(`${movies} ${movies === 1 ? 'movie' : 'movies'}`)
  if (series > 0) parts.push(`${series} series`)
  return parts.join(', ')
}

/** The per-filter empty copy from `LibrarySheet`, when the shelf is not empty itself. */
export function emptyFilterMessage(filter: LibraryFilter): string {
  switch (filter) {
    case 'watched':
      return 'Nothing here is marked watched yet.'
    case 'movies':
      return 'No movies in the library yet.'
    case 'series':
      return 'No TV shows in the library yet.'
    default:
      return 'Nothing to show.'
  }
}
