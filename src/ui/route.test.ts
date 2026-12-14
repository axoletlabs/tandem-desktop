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
    expect(initialRoute('', true, '?code=ABC123')).toEqual({ page: 'discover' })
    expect(initialRoute('#settings', false)).toEqual({ page: 'settings' })
  })

  test('parses search, library sections and detail routes', () => {
    expect(parseRoute('#search')).toEqual({ page: 'search' })
    expect(parseRoute('#/search')).toEqual({ page: 'search' })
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

  test('parses room join links from hash paths and query parameters', () => {
    expect(parseRoute('#/join/ABC123')).toEqual({ page: 'together', inviteCode: 'ABC123' })
    expect(parseRoute('#join/abc123')).toEqual({ page: 'together', inviteCode: 'abc123' })
    expect(parseRoute('#together?code=XYZ789')).toEqual({ page: 'together', inviteCode: 'XYZ789' })
    expect(parseRoute('#discover?code=DISC99')).toEqual({ page: 'together', inviteCode: 'DISC99' })
    expect(parseRoute('', '?code=ROOM42')).toEqual({ page: 'together', inviteCode: 'ROOM42' })
    expect(initialRoute('', false, '?code=ROOM42')).toEqual({ page: 'together', inviteCode: 'ROOM42' })
    expect(parseRoute('#together')).toEqual({ page: 'together' })
  })
})
