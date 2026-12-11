import { describe, expect, it } from 'vitest'

import type { AddonCatalog } from '../models/stremio'
import {
  AddonError,
  buildAddonUrl,
  catalogRequiresExtras,
  catalogSupportsSearch,
  findCatalog,
  parseCatalog,
  parseManifest,
  parseMeta,
  parseStreams,
  supportsResource,
} from './addonProtocol'

function required<T>(value: T | null): T {
  if (value === null) throw new Error('expected a value')
  return value
}

describe('addonProtocol', () => {
  it('liveCinemetaPosterShapeKeepsHttpsAndFullImdbId', () => {
    const [item] = parseCatalog(
      '{"metas":[{"id":"tt33764258","name":"The Odyssey","type":"movie","poster":"https://images.metahub.space/poster/small/tt33764258/img"}]}',
      'movie',
    )
    expect(item?.id).toBe('tt33764258')
    expect(item?.poster).toBe('https://images.metahub.space/poster/small/tt33764258/img')
  })

  it('parsesManifestResourcesCatalogsAndPrefixes', () => {
    const manifest = parseManifest(
      'https://addon.example/',
      `
      {
        "id": "org.example.addon",
        "name": "Example",
        "version": "1.2.3",
        "types": ["movie", "series"],
        "idPrefixes": ["tt"],
        "resources": [
          "catalog",
          {"name": "meta", "types": ["movie"], "idPrefixes": ["tt"]},
          {"name": "stream", "types": ["movie", "series"]}
        ],
        "catalogs": [
          {
            "type": "movie",
            "id": "top",
            "name": "Popular",
            "extra": [
              {"name": "search"},
              {"name": "skip", "isRequired": true}
            ]
          },
          {
            "type": "movie",
            "id": "year",
            "name": "New",
            "extra": [
              {"name": "genre", "isRequired": true, "options": ["2026", "2025"]},
              {"name": "skip"}
            ]
          }
        ]
      }
      `,
    )

    expect(manifest.id).toBe('org.example.addon')
    expect(manifest.baseUrl).toBe('https://addon.example')
    expect(supportsResource(manifest, 'catalog', 'movie')).toBe(true)
    expect(supportsResource(manifest, 'stream', 'series', 'tt123')).toBe(true)
    expect(supportsResource(manifest, 'meta', 'movie', 'tt123')).toBe(true)
    expect(supportsResource(manifest, 'meta', 'series', 'tt123')).toBe(false)
    expect(supportsResource(manifest, 'stream', 'movie', 'kitsu:1')).toBe(false)

    const catalog = required(findCatalog(manifest, 'movie', 'top'))
    expect(catalog.name).toBe('Popular')
    expect(catalogSupportsSearch(catalog)).toBe(true)
    expect(catalogRequiresExtras(catalog)).toBe(true)
    expect(new Set(catalog.extraSupported)).toEqual(new Set(['search', 'skip']))
    expect(new Set(catalog.extraRequired)).toEqual(new Set(['skip']))

    const year = required(findCatalog(manifest, 'movie', 'year'))
    expect(new Set(year.extraSupported)).toEqual(new Set(['genre', 'skip']))
    expect(new Set(year.extraRequired)).toEqual(new Set(['genre']))
    expect(year.extraOptions['genre']).toEqual(['2026', '2025'])
  })

  it('buildsCatalogUrlsWithEncodedSearchAndExtras', () => {
    const catalog: AddonCatalog = {
      type: 'movie',
      id: 'top',
      name: 'Popular',
      extraSupported: ['search', 'skip'],
      extraRequired: [],
      extraOptions: {},
    }
    const url = buildAddonUrl('https://addon.example/', 'catalog', catalog.type, catalog.id, {
      search: 'spider man & friends',
      skip: '20',
    })
    expect(url).toBe(
      'https://addon.example/catalog/movie/top/search=spider%20man%20%26%20friends&skip=20.json',
    )
    expect(buildAddonUrl('https://addon.example', 'catalog', catalog.type, catalog.id)).toBe(
      'https://addon.example/catalog/movie/top.json',
    )
    expect(buildAddonUrl('https://addon.example/', 'meta', 'movie', 'tt0133093')).toBe(
      'https://addon.example/meta/movie/tt0133093.json',
    )
    expect(buildAddonUrl('https://addon.example', 'stream', 'series', 'tt123:1:2')).toBe(
      'https://addon.example/stream/series/tt123:1:2.json',
    )
  })

  it('parsesCatalogIntoMediaItemsWithMediumPosters', () => {
    const items = parseCatalog(
      `
      {
        "metas": [
          {
            "id": "tt0133093",
            "type": "movie",
            "name": "The Matrix",
            "poster": "https://images.example/poster/small/abc.jpg",
            "background": "https://images.example/background/small/def.jpg",
            "releaseInfo": "1999",
            "imdbRating": "8.7",
            "runtime": "136 min",
            "genres": ["Action", "Sci-Fi"],
            "description": "A hacker learns the truth."
          },
          {
            "id": "tt0133093",
            "type": "movie",
            "name": "The Matrix duplicate",
            "poster": "https://images.example/poster/small/abc.jpg"
          },
          {
            "id": "tt0903747",
            "type": "series",
            "name": "Breaking Bad"
          }
        ]
      }
      `,
      'movie',
    )

    expect(items).toHaveLength(2)
    const matrix = items[0]
    expect(matrix?.id).toBe('tt0133093')
    expect(matrix?.type).toBe('movie')
    expect(matrix?.poster).toBe('https://images.example/poster/small/abc.jpg')
    expect(matrix?.background).toBe('https://images.example/background/small/def.jpg')
    expect(matrix?.imdbRating).toBe('8.7')
    expect(matrix?.genres).toEqual(['Action', 'Sci-Fi'])
    expect(items[1]?.type).toBe('series')
  })

  it('parsesMetaAndSortsRealEpisodes', () => {
    const item = required(
      parseMeta(
        `
        {
          "meta": {
            "id": "tt0903747",
            "type": "series",
            "name": "Breaking Bad",
            "poster": "https://images.example/poster/medium/bb.jpg",
            "logo": "https://images.example/logo/medium/bb.png",
            "cast": ["Bryan Cranston", "Aaron Paul"],
            "director": ["Vince Gilligan"],
            "videos": [
              {"id": "tt0903747:2:1", "season": 2, "number": 1, "name": "Seven Thirty-Seven", "released": "2009-03-08"},
              {"id": "tt0903747:0:1", "season": 0, "number": 1, "name": "Special"},
              {"id": "tt0903747:1:2", "season": 1, "number": 2, "name": "Cat's in the Bag...", "overview": "Walt and Jesse clean up."},
              {"id": "tt0903747:1:1", "season": 1, "episode": 1}
            ]
          }
        }
        `,
        'series',
      ),
    )

    expect(item.poster).toBe('https://images.example/poster/medium/bb.jpg')
    expect(item.logo).toBe('https://images.example/logo/medium/bb.png')
    expect(item.cast).toEqual(['Bryan Cranston', 'Aaron Paul'])
    expect(item.director).toEqual(['Vince Gilligan'])
    expect(item.videos).toHaveLength(3)
    expect(item.videos.map((video) => video.season)).toEqual([1, 1, 2])
    expect(item.videos.map((video) => video.episode)).toEqual([1, 2, 1])
    expect(item.videos[0]?.id).toBe('tt0903747:1:1')
    expect(item.videos[0]?.title).toBe('Episode 1')
    expect(item.videos[1]?.id).toBe('tt0903747:1:2')
    expect(item.videos[1]?.overview).toBe('Walt and Jesse clean up.')
  })

  it('keepsDistinctTrailerIdsInPlaybackOrder', () => {
    const item = required(
      parseMeta(
        `
        {
          "meta": {
            "id": "tt1375666",
            "name": "Inception",
            "trailers": [
              {"source": "yt:cdx31ak4KbQ", "type": "Trailer"},
              {"source": "x1234567890", "type": "Clip"},
              {"source": "not-a-youtube-id"},
              {"source": "JE9z-gy4De4", "type": "Trailer"}
            ],
            "trailerStreams": [
              {"ytId": "cdx31ak4KbQ"},
              {"ytId": "Jvurpf91omw"}
            ]
          }
        }
        `,
        'movie',
      ),
    )

    expect(item.trailer).toBe('cdx31ak4KbQ')
    expect(item.alternateTrailers).toEqual(['JE9z-gy4De4', 'Jvurpf91omw'])
  })

  it('parsesStreamsValidatesHashesAndDeduplicates', () => {
    const streams = parseStreams(
      `
      {
        "streams": [
          {
            "name": "Torrentio\\n1080p",
            "title": "Movie 1080p\\nSeeds 20",
            "infoHash": "ABCDEF0123456789ABCDEF0123456789ABCDEF01",
            "fileIdx": 2,
            "sources": ["tracker:udp://tracker.example:1337/announce"],
            "behaviorHints": {"filename": "Movie.1080p.mkv"}
          },
          {
            "name": "Duplicate",
            "infoHash": "abcdef0123456789abcdef0123456789abcdef01",
            "fileIdx": 2
          },
          {
            "name": "External",
            "url": "https://video.example/watch/1",
            "description": "Direct link"
          },
          {
            "name": "Bad hash",
            "infoHash": "not-a-hash"
          },
          {
            "name": "-1 means guess",
            "infoHash": "1111111111111111111111111111111111111111",
            "fileIdx": -1
          }
        ]
      }
      `,
    )

    expect(streams).toHaveLength(3)
    const first = streams[0]
    expect(first?.name).toBe('Torrentio\n1080p')
    expect(first?.infoHash).toBe('abcdef0123456789abcdef0123456789abcdef01')
    expect(first?.fileIdx).toBe(2)
    expect(first?.sources).toEqual(['tracker:udp://tracker.example:1337/announce'])
    expect(first?.behaviorHints?.['filename']).toBe('Movie.1080p.mkv')
    expect(streams[1]?.url).toBe('https://video.example/watch/1')
    expect(streams[1]?.description).toBe('Direct link')
    expect(streams[2]?.fileIdx).toBeNull()
    expect(streams[2]?.url).toBeNull()
  })

  it('rejectsUnreadablePayloads', () => {
    let caught: unknown
    try {
      parseCatalog('not json', 'movie')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(AddonError)
    expect((caught as Error).message.trim()).not.toBe('')
  })

  it('decodesEntitiesInCinemetaDisplayText', () => {
    const movie = required(
      parseMeta(
        '{"meta":{"id":"tt0063350","name":"A &amp; B","description":"&quot;Hello&quot; &#x1F3AC;","cast":["Judith O&apos;Dea","Fran&#231;ois"]}}',
        'movie',
      ),
    )
    expect(movie.name).toBe('A & B')
    expect(movie.description).toBe('"Hello" 🎬')
    expect(movie.cast).toEqual(["Judith O'Dea", 'François'])
  })
})
