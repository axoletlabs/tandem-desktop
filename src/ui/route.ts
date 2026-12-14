import type { MediaType } from '../core/models/stremio'

export type Page = 'discover' | 'search' | 'library' | 'together' | 'addons' | 'settings'
export type LibrarySection = 'all' | 'recent' | 'movies' | 'series'

export type Route =
  | { page: 'discover' }
  | { page: 'search' }
  | { page: 'library'; section: LibrarySection }
  | { page: 'together'; inviteCode?: string }
  | { page: 'addons' }
  | { page: 'settings' }
  | { page: 'detail'; type: MediaType; id: string; episodeId?: string }

const librarySections = new Set<LibrarySection>(['recent', 'movies', 'series'])

function readCodeParam(query: string | undefined): string | undefined {
  if (!query) return undefined
  const code = new URLSearchParams(query).get('code')?.trim()
  return code || undefined
}

export function parseRoute(hash: string, search = ''): Route {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  const [withoutQuery, hashQuery] = raw.split('?')
  const trimmed = (withoutQuery ?? '').startsWith('/') ? (withoutQuery ?? '').slice(1) : (withoutQuery ?? '')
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

  if (path === 'join') {
    let code: string | undefined
    if (second) {
      try { code = decodeURIComponent(second).trim() || undefined } catch { code = second.trim() || undefined }
    }
    return { page: 'together', inviteCode: code ?? readCodeParam(hashQuery) ?? readCodeParam(search) }
  }

  if (path === 'together') {
    let code: string | undefined
    if (second) {
      try { code = decodeURIComponent(second).trim() || undefined } catch { code = second.trim() || undefined }
    }
    const inviteCode = code ?? readCodeParam(hashQuery) ?? readCodeParam(search)
    return inviteCode ? { page: 'together', inviteCode } : { page: 'together' }
  }

  if (path === 'library') {
    const section: LibrarySection = second && librarySections.has(second as LibrarySection)
      ? (second as LibrarySection)
      : 'all'
    return { page: 'library', section }
  }

  if (path === 'search' || path === 'addons' || path === 'settings') {
    return { page: path }
  }

  const queryCode = readCodeParam(hashQuery) ?? readCodeParam(search)
  if ((!path || path === 'discover') && queryCode) {
    return { page: 'together', inviteCode: queryCode }
  }

  return { page: 'discover' }
}

/**
 * Resolves the first route on boot. A cold launch of the desktop app always lands on Discover
 * rather than any stray cached hash (for example `#settings`). Browser routes still honor
 * explicit deep hashes like `/#settings`, `/#library/movies`, `/#/join/CODE`, or `?code=CODE`.
 */
export function initialRoute(hash: string, coldDesktopLaunch: boolean, search = ''): Route {
  if (coldDesktopLaunch) return { page: 'discover' }
  return parseRoute(hash, search)
}
