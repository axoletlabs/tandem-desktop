import type { MediaType } from '../core/models/stremio'

export type Page = 'discover' | 'library' | 'together' | 'addons' | 'settings'
export type LibrarySection = 'all' | 'recent' | 'movies' | 'series'

export type Route =
  | { page: 'discover' }
  | { page: 'library'; section: LibrarySection }
  | { page: 'together' }
  | { page: 'addons' }
  | { page: 'settings' }
  | { page: 'detail'; type: MediaType; id: string; episodeId?: string }

const librarySections = new Set<LibrarySection>(['recent', 'movies', 'series'])

export function parseRoute(hash: string): Route {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  const trimmed = raw.startsWith('/') ? raw.slice(1) : raw
  const [path, second, third, fourth] = trimmed.split('/')

  if (path === 'detail' && (second === 'movie' || second === 'series') && third) {
    try {
      return {
        page: 'detail',
        type: second,
        id: decodeURIComponent(third),
        episodeId: fourth ? decodeURIComponent(fourth) : undefined,
      }
    } catch {
      return { page: 'discover' }
    }
  }

  if (path === 'library') {
    const section: LibrarySection = second && librarySections.has(second as LibrarySection)
      ? (second as LibrarySection)
      : 'all'
    return { page: 'library', section }
  }

  if (path === 'together' || path === 'addons' || path === 'settings') {
    return { page: path }
  }

  return { page: 'discover' }
}

/**
 * Resolves the first route on boot. A cold launch of the desktop app always lands on Discover
 * rather than any stray cached hash (for example `#settings`). Browser routes still honor
 * explicit deep hashes like `/#settings` or `/#library/movies`.
 */
export function initialRoute(hash: string, coldDesktopLaunch: boolean): Route {
  if (coldDesktopLaunch) return { page: 'discover' }
  return parseRoute(hash)
}
