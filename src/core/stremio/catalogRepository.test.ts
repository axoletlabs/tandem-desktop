import { describe, expect, test } from 'vitest'
import type { MetaPreview } from '../models/stremio'
import { CatalogRepository, dedupeCatalogRails, defaultManifests, discoverRails, trendingTitles } from './catalogRepository'
import { parseManifest } from './addonProtocol'
import type { HttpTransport } from './httpTransport'

function fakeTransport(reply: (url: string) => { body: unknown; status?: number }) {
  const calls: string[] = []
  const timeouts: (number | undefined)[] = []
  const transport: HttpTransport = {
    execute({ url, timeoutMs }, signal) {
      signal?.throwIfAborted()
      calls.push(url)
      timeouts.push(timeoutMs)
      const { body, status = 200 } = reply(url)
      return Promise.resolve({ status, body: JSON.stringify(body), headers: {} })
    },
  }
  return { calls, timeouts, transport }
}

const film = { id: 'tt0816692', name: 'Interstellar', type: 'movie' }
const series = { id: 'tt14452776', name: 'The Bear', type: 'series' }
const signal = () => new AbortController().signal

describe('Discover', () => {
  test('uses the Android default order and newest available Cinemeta year', () => {
    expect(defaultManifests.map(({ name }) => name)).toEqual(['Cinemeta', 'Torrentio'])
    const rails = discoverRails(defaultManifests, 2025)
    expect(rails.map(({ id }) => id)).toEqual([
      'popular-movies', 'popular-series', 'top-rated-movies', 'top-rated-series', 'new-movies', 'new-series',
    ])
    expect(rails[4].url).toContain('/catalog/movie/year/genre=2025.json')
  })

  test('interleaves popular films and shows without duplicating titles', async () => {
    const { transport } = fakeTransport((url) => ({ body: { metas: url.includes('/movie/') ? [film, film] : [series] } }))
    const repository = new CatalogRepository(transport)
    const movies = await repository.loadRail(repository.rails[0], signal())
    const shows = await repository.loadRail(repository.rails[1], signal())
    expect(trendingTitles(movies, shows).map(({ id }) => id)).toEqual([film.id, series.id])
  })

  test('deduplicates titles across Trending now and subsequent catalog rails', () => {
    const make = (id: string, type: 'movie' | 'series'): MetaPreview => ({
      id, type, name: id, poster: null, background: null, description: null,
      releaseInfo: null, imdbRating: null, runtime: null, genres: [], trailer: null,
    })
    const movies = Array.from({ length: 8 }, (_, index) => make(`m${index + 1}`, 'movie'))
    const shows = Array.from({ length: 8 }, (_, index) => make(`s${index + 1}`, 'series'))
    const trending = trendingTitles(movies, shows)
    const deduped = dedupeCatalogRails([
      { id: 'trending', items: trending },
      { id: 'popular-movies', items: movies },
      { id: 'popular-series', items: shows },
      { id: 'top-rated-movies', items: [movies[0], movies[5], make('m9', 'movie')] },
    ])
    expect(deduped.get('trending')?.map(({ id }) => id)).toEqual([
      'm1', 's1', 'm2', 's2', 'm3', 's3', 'm4', 's4', 'm5', 's5',
    ])
    expect(deduped.get('popular-movies')?.map(({ id }) => id)).toEqual(['m6', 'm7', 'm8'])
    expect(deduped.get('popular-series')?.map(({ id }) => id)).toEqual(['s6', 's7', 's8'])
    expect(deduped.get('top-rated-movies')?.map(({ id }) => id)).toEqual(['m9'])
  })
})

describe('Search', () => {
  test('requests matching searchable catalogs with encoded path extras', async () => {
    const { calls, transport } = fakeTransport(() => ({ body: { metas: [film] } }))
    const results = await new CatalogRepository(transport).search('  Space   & time ', 'movie', signal())
    expect(calls).toEqual(['https://v3-cinemeta.strem.io/catalog/movie/top/search=Space%20%26%20time.json'])
    expect(results.map(({ id }) => id)).toEqual([film.id])
  })

  test('keeps working results if a different media type fails', async () => {
    const { transport } = fakeTransport((url) => url.includes('/movie/')
      ? { body: { metas: [film] } }
      : { body: {}, status: 503 })
    await expect(new CatalogRepository(transport).search(film.name, 'all', signal()))
      .resolves.toMatchObject([{ id: film.id }])
  })

  test('distinguishes no matches from a media type whose catalogs all failed', async () => {
    const { transport } = fakeTransport((url) => url.includes('/movie/')
      ? { body: { metas: [] } }
      : { body: {}, status: 503 })
    const repository = new CatalogRepository(transport)
    await expect(repository.search('missing title', 'movie', signal())).resolves.toEqual([])
    await expect(repository.search('missing title', 'all', signal())).rejects.toThrow('Search could not load')
  })
})

describe('Detail and sources', () => {
  test('tries the next metadata addon and retains the series episode id in source requests', async () => {
    const mirror = parseManifest('https://mirror.example', JSON.stringify({
      id: 'mirror', name: 'Mirror', resources: ['meta'], types: ['series'], idPrefixes: ['tt'],
    }))
    const episodeId = `${series.id}:1:2`
    const { calls, timeouts, transport } = fakeTransport((url) => {
      if (url.includes('v3-cinemeta')) return { body: {}, status: 404 }
      if (url.includes('mirror.example')) return {
        body: { meta: { ...series, videos: [{ id: episodeId, season: 1, number: 2, name: 'Hands' }] } },
      }
      return { body: { streams: [{ url: 'https://media.example/video.mp4' }] } }
    })
    const repository = new CatalogRepository(transport, [...defaultManifests, mirror])
    const detail = await repository.details('series', series.id, signal())
    const sources = await repository.sources('series', detail?.videos[0].id ?? '', signal())
    expect(detail?.videos[0].title).toBe('Hands')
    expect(calls).toEqual([
      `https://v3-cinemeta.strem.io/meta/series/${series.id}.json`,
      `https://mirror.example/meta/series/${series.id}.json`,
      `https://torrentio.strem.fun/stream/series/${episodeId}.json`,
    ])
    expect(timeouts).toEqual([12_000, 12_000, 25_000])
    expect(sources).toMatchObject([{ source: { url: 'https://media.example/video.mp4' } }])
  })

  test('distinguishes an unavailable title from transport trouble', async () => {
    const missing = new CatalogRepository(fakeTransport(() => ({ body: {}, status: 404 })).transport)
    const offline = new CatalogRepository(fakeTransport(() => ({ body: {}, status: 503 })).transport)
    await expect(missing.details('movie', film.id, signal())).resolves.toBeNull()
    await expect(offline.details('movie', film.id, signal())).rejects.toThrow('Details could not load')
    await expect(missing.sources('movie', film.id, signal())).resolves.toEqual([])
    await expect(offline.sources('movie', film.id, signal())).rejects.toThrow('Sources could not load')
  })

  test('keeps a metadata transport failure when a mirror has no copy of the title', async () => {
    const mirror = parseManifest('https://mirror.example', JSON.stringify({
      id: 'mirror', name: 'Mirror', resources: ['meta'], types: ['movie'],
    }))
    const { transport } = fakeTransport((url) => ({ body: {}, status: url.includes('mirror.example') ? 404 : 503 }))
    const repository = new CatalogRepository(transport, [...defaultManifests, mirror])
    await expect(repository.details('movie', film.id, signal())).rejects.toThrow('Details could not load')
  })
})
