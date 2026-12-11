import type { ReleaseInfo } from '../../core/sources/releaseInfo'

/**
 * The Android `SourceFilter` from SourceSheet.kt: one quality, one language, one source type,
 * and an HDR flag. Chips are built from what the current results actually contain, so a picker
 * never offers a filter that would empty the list on its own.
 */
export type SourceFilter = {
  quality: string | null
  hdr: boolean
  language: string | null
  source: string | null
}

export const NO_FILTER: SourceFilter = { quality: null, hdr: false, language: null, source: null }

const QUALITIES: readonly string[] = ['4K', '1080p', '720p', '480p']
const LANGUAGES: readonly string[] = ['Multi', 'EN', 'HI', 'FR', 'ES', 'DE', 'IT', 'PT', 'RU', 'JA', 'KO', 'ZH', 'AR']
const SOURCE_TYPES: readonly string[] = ['BluRay', 'WEB', 'HDTV']

export type FilterChip = {
  kind: 'all' | 'quality' | 'hdr' | 'language' | 'source'
  label: string
}

export function isFilterActive(filter: SourceFilter): boolean {
  return filter.quality !== null || filter.hdr || filter.language !== null || filter.source !== null
}

export function matchesFilter(info: ReleaseInfo, filter: SourceFilter): boolean {
  if (filter.quality !== null && info.quality !== filter.quality) return false
  if (filter.hdr && !info.isHdr) return false
  if (filter.language !== null && !info.languages.includes(filter.language)) return false
  if (filter.source !== null && info.source !== filter.source) return false
  return true
}

/** All, qualities in descending order, HDR when present, up to four languages, then sources. */
export function buildChips(infos: readonly ReleaseInfo[]): FilterChip[] {
  const chips: FilterChip[] = [{ kind: 'all', label: 'All' }]
  for (const quality of QUALITIES) {
    if (infos.some((info) => info.quality === quality)) chips.push({ kind: 'quality', label: quality })
  }
  if (infos.some((info) => info.isHdr)) chips.push({ kind: 'hdr', label: 'HDR' })
  for (const language of LANGUAGES.filter((tag) => infos.some((info) => info.languages.includes(tag))).slice(0, 4)) {
    chips.push({ kind: 'language', label: language })
  }
  for (const source of SOURCE_TYPES) {
    if (infos.some((info) => info.source === source)) chips.push({ kind: 'source', label: source })
  }
  return chips
}

/** One All chip alone means there is nothing worth filtering, so the row stays hidden. */
export function shouldShowFilterRow(chips: readonly FilterChip[]): boolean {
  return chips.length > 2
}

export function isChipSelected(filter: SourceFilter, chip: FilterChip): boolean {
  switch (chip.kind) {
    case 'all': return !isFilterActive(filter)
    case 'quality': return filter.quality === chip.label
    case 'hdr': return filter.hdr
    case 'language': return filter.language === chip.label
    case 'source': return filter.source === chip.label
  }
}

export function selectChip(filter: SourceFilter, chip: FilterChip): SourceFilter {
  switch (chip.kind) {
    case 'all': return NO_FILTER
    case 'quality': return { ...filter, quality: filter.quality === chip.label ? null : chip.label }
    case 'hdr': return { ...filter, hdr: !filter.hdr }
    case 'language': return { ...filter, language: filter.language === chip.label ? null : chip.label }
    case 'source': return { ...filter, source: filter.source === chip.label ? null : chip.label }
  }
}

/** `formatCount` from SourceSheet.kt: `1.2k` above a thousand, a bare number below. */
export function formatCount(value: number): string {
  if (value < 1000) return String(value)
  return `${(value / 1000).toFixed(1)}k`.replace('.0k', 'k')
}
