import { describe, expect, test } from 'vitest'
import { initialRoute, parseRoute } from './route'

describe('route parsing', () => {
  test('defaults empty and unknown hashes to Discover', () => {
    expect(parseRoute('')).toEqual({ page: 'discover' })
    expect(parseRoute('#')).toEqual({ page: 'discover' })
    expect(parseRoute('#/')).toEqual({ page: 'discover' })
    expect(parseRoute('#unknown')).toEqual({ page: 'discover' })
    expect(parseRoute('#discover')).toEqual({ page: 'discover' })
  })

  test('always opens Discover on a cold desktop launch even with a stale hash', () => {
    expect(initialRoute('#settings', true)).toEqual({ page: 'discover' })
    expect(initialRoute('', true)).toEqual({ page: 'discover' })
    expect(initialRoute('#settings', false)).toEqual({ page: 'settings' })
  })

  test('parses library sections and detail routes', () => {
    expect(parseRoute('#library')).toEqual({ page: 'library', section: 'all' })
    expect(parseRoute('#library/recent')).toEqual({ page: 'library', section: 'recent' })
    expect(parseRoute('#library/movies')).toEqual({ page: 'library', section: 'movies' })
    expect(parseRoute('#library/series')).toEqual({ page: 'library', section: 'series' })
    expect(parseRoute('#library/other')).toEqual({ page: 'library', section: 'all' })
    expect(parseRoute('#detail/series/tt14452776/tt14452776%3A1%3A2')).toEqual({
      page: 'detail',
      type: 'series',
      id: 'tt14452776',
      episodeId: 'tt14452776:1:2',
    })
  })
})
