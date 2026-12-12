import type { AddonCatalog, AddonManifest, MediaType, MetaDetail, MetaPreview, SubtitleOption } from '../models/stremio'
import type { SourceEntry } from '../sources/sourceRanking'
import { indexSources } from '../sources/sourceRanking'
import {
  buildAddonUrl, catalogSupportsSearch, findCatalog, isPlainCatalog, parseCatalog,
  parseManifest, parseMeta, parseStreams, parseSubtitles, supportsResource,
} from './addonProtocol'
import { CatalogSearch, cleanSearchInput, distinctTitles } from './catalogSearch'
import { defaultAddons } from './defaultAddons'
import type { DiskCache } from './diskCache'
import { HttpStatusError, responseBody } from './httpTransport'
import type { HttpTransport } from './httpTransport'

export type TypeFilter = MediaType | 'all'

const catalogTtlMs = 600_000
const catalogTimeoutMs = 12_000
const metaTimeoutMs = 12_000
const streamTimeoutMs = 25_000

export type RailState =
  | { status: 'loading' }
  | { status: 'ready'; items: MetaPreview[]; stale?: boolean }
  | { status: 'error' }

export interface CatalogRail {
  id: string
  label: string
  type: MediaType
  url: string
}

const railPlans = [
  ['popular-movies', 'Popular movies', 'movie', 'top'],
  ['popular-series', 'Popular series', 'series', 'top'],
  ['top-rated-movies', 'Top rated movies', 'movie', 'imdbRating'],
  ['top-rated-series', 'Top rated series', 'series', 'imdbRating'],
  ['new-movies', 'New movies', 'movie', 'year'],
  ['new-series', 'New series', 'series', 'year'],
] as const

export const defaultManifests: readonly AddonManifest[] = defaultAddons
  .map(({ baseUrl, manifest }) => parseManifest(baseUrl, JSON.stringify(manifest)))

function isMediaType(type: string): type is MediaType {
  return type === 'movie' || type === 'series'
}

function railExtras(catalog: AddonCatalog, currentYear: number): Record<string, string> {
  const genres = catalog.extraOptions.genre ?? []
  if (catalog.id === 'year') {
    const years = genres.map(Number).filter((year) => Number.isInteger(year) && year >= 1900 && year <= 2100)
      .sort((a, b) => b - a)
    return { genre: String(years.find((year) => year <= currentYear) ?? years[0] ?? currentYear) }
  }
  return catalog.extraRequired.includes('genre') && genres[0] ? { genre: genres[0] } : {}
}

export function discoverRails(manifests: readonly AddonManifest[], currentYear = new Date().getUTCFullYear()): CatalogRail[] {
  const rails: CatalogRail[] = []
  const used = new Set<string>()
  const keyOf = (manifest: AddonManifest, catalog: AddonCatalog) => `${manifest.baseUrl}|${catalog.type}|${catalog.id}`

  for (const [id, label, type, catalogId] of railPlans) {
    for (const manifest of manifests) {
      const catalog = findCatalog(manifest, type, catalogId)
      if (!catalog || !supportsResource(manifest, 'catalog', type)) continue
      used.add(keyOf(manifest, catalog))
      rails.push({
        id, label, type,
        url: buildAddonUrl(manifest.baseUrl, 'catalog', type, catalog.id, railExtras(catalog, currentYear)),
      })
      break
    }
  }

  for (const manifest of manifests) {
    for (const catalog of manifest.catalogs) {
      if (!isMediaType(catalog.type) || !isPlainCatalog(catalog) || !supportsResource(manifest, 'catalog', catalog.type)) continue
      const id = keyOf(manifest, catalog)
      if (used.has(id)) continue
      used.add(id)
      const kind = catalog.type === 'movie' ? 'movies' : 'series'
      const label = catalog.name.toLowerCase().includes(kind) ? catalog.name : `${catalog.name} ${kind}`
      rails.push({
        id, label, type: catalog.type,
        url: buildAddonUrl(manifest.baseUrl, 'catalog', catalog.type, catalog.id),
      })
      if (rails.length >= 24) return rails
    }
  }
  return rails
}

export function trendingTitles(
  movies: readonly MetaPreview[],
  series: readonly MetaPreview[],
  maxPairs = 5,
): MetaPreview[] {
  return distinctTitles(Array.from({ length: maxPairs }, (_, index) => [movies[index], series[index]])
    .flat()
    .filter((title): title is MetaPreview => title !== undefined))
}

/**
 * Deduplicates titles across ordered Discover rails so an item shown in an earlier rail
 * (such as Trending now) never repeats in a lower rail (such as Popular movies).
 */
export function dedupeCatalogRails(
  rails: ReadonlyArray<{ id: string; items?: readonly MetaPreview[] }>,
): Map<string, MetaPreview[]> {
  const seen = new Set<string>()
  const result = new Map<string, MetaPreview[]>()
  for (const rail of rails) {
    if (!rail.items) continue
    const unique: MetaPreview[] = []
    for (const item of rail.items) {
      const key = `${item.type}|${item.id}`
      if (seen.has(key)) continue
      seen.add(key)
      unique.push(item)
    }
    result.set(rail.id, unique)
  }
  return result
}

interface SearchTarget {
  url: string
  type: MediaType
}

function searchTargets(manifests: readonly AddonManifest[], term: string, type: TypeFilter): SearchTarget[] {
  return manifests.flatMap((manifest) => manifest.catalogs.flatMap((catalog) => {
    if (!isMediaType(catalog.type) || (type !== 'all' && catalog.type !== type)
      || !catalogSupportsSearch(catalog) || !supportsResource(manifest, 'catalog', catalog.type)) return []
    const extras: Record<string, string> = { search: term }
    for (const required of catalog.extraRequired) {
      if (required === 'search') continue
      const value = required === 'skip' ? '0' : catalog.extraOptions[required]?.[0]
      if (!value) return []
      extras[required] = value
    }
    return [{ type: catalog.type, url: buildAddonUrl(manifest.baseUrl, 'catalog', catalog.type, catalog.id, extras) }]
  }))
}

export class CatalogRepository {
  readonly rails: CatalogRail[]

  constructor(
    private readonly http: HttpTransport,
    readonly manifests: readonly AddonManifest[] = defaultManifests,
    private readonly cache?: DiskCache,
  ) {
    this.rails = discoverRails(manifests)
  }

  async loadRails(
    targets: readonly CatalogRail[], signal: AbortSignal,
    publish: (updates: Record<string, RailState>) => void,
  ): Promise<void> {
    // Match AddonRepository.loadRails on Android. Publish one ordered cache snapshot,
    // then update individual slots as their network requests finish.
    const saved = await Promise.all(targets.map(async (rail) => {
      const entry = await this.cache?.read(rail.url)
      if (entry && !signal.aborted) {
        try {
          const items = parseCatalog(entry.body, rail.type)
          return { rail, items, fresh: entry.isFresh(catalogTtlMs) }
        } catch { /* Treat corrupt entries as misses. */ }
      }
      return { rail, items: undefined, fresh: false }
    }))
    if (signal.aborted) return
    const initial: Record<string, RailState> = {}
    for (const { rail, items, fresh } of saved) {
      initial[rail.id] = items && (items.length || fresh) ? { status: 'ready', items } : { status: 'loading' }
    }
    publish(initial)

    await Promise.all(saved.map(async ({ rail, items, fresh }) => {
      if (fresh || signal.aborted) return
      let state: RailState
      try {
        const body = await this.read(rail.url, catalogTimeoutMs, signal)
        if (signal.aborted) return
        state = { status: 'ready', items: parseCatalog(body, rail.type) }
        void this.cache?.write(rail.url, body)
      } catch {
        if (signal.aborted) return
        state = items?.length ? { status: 'ready', items, stale: true } : { status: 'error' }
      }
      publish({ [rail.id]: state })
    }))
  }

  async search(query: string, type: TypeFilter, signal: AbortSignal): Promise<MetaPreview[]> {
    const term = cleanSearchInput(query)
    if (!term) return []
    const targets = searchTargets(this.manifests, term, type)
    const outcomes = await Promise.allSettled(targets.map(({ url, type }) =>
      this.readCached(url, catalogTimeoutMs, catalogTtlMs, signal, (body) => parseCatalog(body, type))))
    signal.throwIfAborted()
    const successful = outcomes.flatMap((outcome, index) =>
      outcome.status === 'fulfilled' ? [{ items: outcome.value, type: targets[index].type }] : [])
    const results = new CatalogSearch(term).rankCatalogs(successful.map(({ items }) => items))
    if (results.length) return results
    if (targets.some(({ type }) => !successful.some((outcome) => outcome.type === type))) {
      throw new Error('Search could not load')
    }
    return []
  }

  async details(type: MediaType, id: string, signal: AbortSignal): Promise<MetaDetail | null> {
    const manifests = this.providers('meta', type, id)
    let failed = false
    for (const manifest of manifests) {
      try {
        const url = buildAddonUrl(manifest.baseUrl, 'meta', type, id)
        const detail = await this.readCached(url, metaTimeoutMs, 1_800_000, signal, (body) => parseMeta(body, type))
        if (detail) return detail
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof HttpStatusError) || error.status !== 404) failed = true
      }
    }
    if (failed) throw new Error('Details could not load')
    return null
  }

  // TandemViewModel.rankedSources keeps the last 24 non-empty lists for a minute.
  // The cache belongs to this provider set and never persists signed stream URLs.
  private sourceCache = new Map<string, { at: number; entries: SourceEntry[] }>()
  private sourceLoads = new Map<string, {
    work: Promise<SourceEntry[]>; controller: AbortController; readers: number
  }>()

  async sources(type: MediaType, id: string, signal: AbortSignal, refresh = false) {
    signal.throwIfAborted()
    const key = type + '|' + id
    const cached = this.sourceCache.get(key)
    if (!refresh && cached && Date.now() - cached.at < 60_000) return cached.entries
    this.sourceCache.delete(key)
    let load = this.sourceLoads.get(key)
    if (!load || load.controller.signal.aborted) {
      const controller = new AbortController()
      const work = this.fetchSources(type, id, controller.signal).then((entries) => {
        if (entries.length && !controller.signal.aborted) {
          this.sourceCache.set(key, { entries, at: Date.now() })
          if (this.sourceCache.size > 24) this.sourceCache.delete(this.sourceCache.keys().next().value!)
        }
        return entries
      }).finally(() => {
        if (this.sourceLoads.get(key)?.controller === controller) this.sourceLoads.delete(key)
      })
      load = { work, controller, readers: 0 }
      this.sourceLoads.set(key, load)
    }
    const shared = load
    shared.readers++
    return new Promise<SourceEntry[]>((resolve, reject) => {
      const cancel = () => reject(signal.reason instanceof Error ? signal.reason : new DOMException('Cancelled', 'AbortError'))
      signal.addEventListener('abort', cancel, { once: true })
      shared.work.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
    }).finally(() => {
      if (--shared.readers === 0 && signal.aborted) shared.controller.abort()
    })
  }

  private async fetchSources(type: MediaType, id: string, signal: AbortSignal) {
    const outcomes = await Promise.allSettled(this.providers('stream', type, id).map(async (manifest) => {
      try {
        return parseStreams(await this.read(buildAddonUrl(manifest.baseUrl, 'stream', type, id), streamTimeoutMs, signal))
      } catch (error) {
        if (error instanceof HttpStatusError && error.status === 404) return []
        throw error
      }
    }))
    signal.throwIfAborted()
    const loaded = outcomes.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])
    if (outcomes.length > 0 && !loaded.length) throw new Error('Sources could not load')
    return indexSources(loaded.flat())
  }

  async subtitles(type: MediaType, id: string, signal: AbortSignal): Promise<SubtitleOption[]> {
    const results = await Promise.allSettled(this.providers('subtitles', type, id).map(async (manifest) => {
      const url = buildAddonUrl(manifest.baseUrl, 'subtitles', type, id)
      return parseSubtitles(await this.read(url, metaTimeoutMs, signal)).map((track) => ({ ...track, addon: manifest.name }))
    }))
    signal.throwIfAborted()
    const seen = new Set<string>()
    return results.flatMap((result) => result.status === 'fulfilled' ? result.value : []).filter((track) => {
      if (seen.has(track.url)) return false
      seen.add(track.url)
      return true
    })
  }

  private providers(resource: 'meta' | 'stream' | 'subtitles', type: MediaType, id: string): AddonManifest[] {
    return this.manifests.filter((manifest) => supportsResource(manifest, resource, type, id.split(':')[0]))
  }

  private async read(url: string, timeoutMs: number, signal: AbortSignal): Promise<string> {
    return responseBody(await this.http.execute({ url, timeoutMs }, signal))
  }

  private async readCached<T>(
    url: string, timeoutMs: number, ttlMs: number, signal: AbortSignal, parse: (body: string) => T,
  ): Promise<T> {
    const cached = await this.cache?.read(url)
    signal.throwIfAborted()
    if (cached?.isFresh(ttlMs)) {
      try { return parse(cached.body) } catch { /* Refresh an unreadable entry. */ }
    }
    try {
      const body = await this.read(url, timeoutMs, signal)
      const value = parse(body)
      if (value !== null) void this.cache?.write(url, body)
      return value
    } catch (error) {
      signal.throwIfAborted()
      if (cached) {
        try { return parse(cached.body) } catch { /* Keep the live request error. */ }
      }
      throw error
    }
  }
}
