import { describe, expect, test } from 'vitest'
import type { ReleaseInfo } from '../../core/sources/releaseInfo'
import {
  NO_FILTER, buildChips, formatCount, isChipSelected, isFilterActive, matchesFilter, selectChip,
  shouldShowFilterRow,
} from './sourceFilter'
import type { SourceFilter } from './sourceFilter'

function release(overrides: Partial<ReleaseInfo> = {}): ReleaseInfo {
  return {
    title: 'Fixture release',
    languages: [],
    detail: '',
    isHdr: false,
    ...overrides,
  }
}

describe('source filters', () => {
  test('starts inactive and turns active on any pick', () => {
    expect(isFilterActive(NO_FILTER)).toBe(false)
    expect(isFilterActive(selectChip(NO_FILTER, { kind: 'quality', label: '1080p' }))).toBe(true)
    expect(isFilterActive(selectChip(NO_FILTER, { kind: 'hdr', label: 'HDR' }))).toBe(true)
  })

  test('matches only the selected quality, HDR, language and source together', () => {
    const filter: SourceFilter = { quality: '1080p', hdr: true, language: 'EN', source: 'WEB' }
    expect(matchesFilter(release({ quality: '1080p', isHdr: true, languages: ['EN'], source: 'WEB' }), filter)).toBe(true)
    expect(matchesFilter(release({ quality: '720p', isHdr: true, languages: ['EN'], source: 'WEB' }), filter)).toBe(false)
    expect(matchesFilter(release({ quality: '1080p', isHdr: false, languages: ['EN'], source: 'WEB' }), filter)).toBe(false)
    expect(matchesFilter(release({ quality: '1080p', isHdr: true, languages: ['FR'], source: 'WEB' }), filter)).toBe(false)
    expect(matchesFilter(release({ quality: '1080p', isHdr: true, languages: ['EN'], source: 'BluRay' }), filter)).toBe(false)
  })

  test('builds All, quality, HDR, language and source chips in Android order', () => {
    const chips = buildChips([
      release({ quality: '1080p', languages: ['EN', 'FR'], source: 'WEB' }),
      release({ quality: '4K', isHdr: true, languages: ['EN', 'HI'], source: 'BluRay' }),
      release({ quality: '720p', source: 'HDTV' }),
    ])
    expect(chips.map((chip) => chip.label)).toEqual(['All', '4K', '1080p', '720p', 'HDR', 'EN', 'HI', 'FR', 'BluRay', 'WEB', 'HDTV'])
  })

  test('keeps at most four languages and skips absent filters', () => {
    const chips = buildChips([
      release({ languages: ['Multi', 'EN', 'HI', 'FR', 'ES', 'DE'] }),
    ])
    expect(chips.map((chip) => chip.label)).toEqual(['All', 'Multi', 'EN', 'HI', 'FR'])
  })

  test('hides the chip row unless All plus more than one filter exists', () => {
    expect(shouldShowFilterRow(buildChips([release()]))).toBe(false)
    expect(shouldShowFilterRow(buildChips([release({ quality: '1080p' })]))).toBe(false)
    expect(shouldShowFilterRow(buildChips([release({ quality: '1080p', source: 'WEB' })]))).toBe(true)
  })

  test('selecting a chip again clears it and All resets every field', () => {
    const quality = selectChip(NO_FILTER, { kind: 'quality', label: '1080p' })
    expect(quality.quality).toBe('1080p')
    expect(selectChip(quality, { kind: 'quality', label: '1080p' })).toEqual(NO_FILTER)

    const combined = selectChip(selectChip(quality, { kind: 'hdr', label: 'HDR' }), { kind: 'language', label: 'EN' })
    expect(combined).toEqual({ quality: '1080p', hdr: true, language: 'EN', source: null })
    expect(selectChip(combined, { kind: 'all', label: 'All' })).toEqual(NO_FILTER)
  })

  test('reports chip selection against the current filter', () => {
    const filter = selectChip(selectChip(NO_FILTER, { kind: 'source', label: 'WEB' }), { kind: 'language', label: 'EN' })
    expect(isChipSelected(filter, { kind: 'source', label: 'WEB' })).toBe(true)
    expect(isChipSelected(filter, { kind: 'language', label: 'EN' })).toBe(true)
    expect(isChipSelected(filter, { kind: 'quality', label: '1080p' })).toBe(false)
    expect(isChipSelected(filter, { kind: 'all', label: 'All' })).toBe(false)
    expect(isChipSelected(NO_FILTER, { kind: 'all', label: 'All' })).toBe(true)
  })

  test('formats seed counts like the Android picker', () => {
    expect(formatCount(0)).toBe('0')
    expect(formatCount(48)).toBe('48')
    expect(formatCount(999)).toBe('999')
    expect(formatCount(1000)).toBe('1k')
    expect(formatCount(1200)).toBe('1.2k')
    expect(formatCount(12_400)).toBe('12.4k')
  })
})
