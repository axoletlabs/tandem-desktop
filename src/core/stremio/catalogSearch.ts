interface SearchTitle {
  id: string
  name: string
  type: string
}

const providerMatch = 5
const relevancePenalties = [0, 2, 2, 5, 6, 7]

export function cleanSearchInput(query: string): string {
  return query.trim().replace(/\s+/gu, ' ')
}

function searchTitle(text: string): string {
  return text.toLowerCase().normalize('NFD')
    .replace(/([a-z])\p{M}+/gu, '$1')
    .normalize('NFC')
    .replace(/['’]/gu, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
}

export function distinctTitles<T extends SearchTitle>(items: readonly T[]): T[] {
  const seen = new Set<string>()
  return items.filter(({ id, type }) => {
    const key = `${type}|${id}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export class CatalogSearch {
  private readonly needle: string
  private readonly compactNeedle: string
  private readonly tokens: string[]

  constructor(query: string) {
    this.needle = searchTitle(query)
    this.compactNeedle = this.needle.replaceAll(' ', '')
    this.tokens = this.needle.split(' ')
  }

  matches(item: SearchTitle): boolean {
    return this.relevance(item.name) < providerMatch
  }

  rank<T extends SearchTitle>(items: readonly T[]): T[] {
    return distinctTitles(items).map((item) => ({ item, relevance: this.relevance(item.name) }))
      .sort((a, b) => a.relevance - b.relevance)
      .map(({ item }) => item)
  }

  rankCatalogs<T extends SearchTitle>(catalogs: readonly (readonly T[])[]): T[] {
    const hits = catalogs.flatMap((items) => items.map((item, position) => ({
      item, position, relevance: this.relevance(item.name),
    })))
    const prefixMatches = new Map<string, Set<string>>()
    for (const { item, position, relevance } of hits) {
      if (position >= 8 || relevance > 2) continue
      const matches = prefixMatches.get(item.type) ?? new Set<string>()
      matches.add(item.id)
      prefixMatches.set(item.type, matches)
    }
    const [lead, runnerUp] = [...prefixMatches].sort((a, b) => b[1].size - a[1].size)
    const dominantType = lead && lead[1].size >= 4 && lead[1].size - (runnerUp?.[1].size ?? 0) >= 3
      ? lead[0]
      : undefined
    const score = ({ item, position, relevance }: (typeof hits)[number]) =>
      position + relevancePenalties[relevance] + (dominantType && item.type !== dominantType ? 6 : 0)

    return distinctTitles(hits.sort((a, b) => score(a) - score(b)).map(({ item }) => item))
  }

  private relevance(title: string): number {
    if (!this.needle) return providerMatch
    const name = searchTitle(title)
    const compactName = name.replaceAll(' ', '')
    const compactMatch = this.compactNeedle.length >= 3
    if (name === this.needle || (compactMatch && compactName === this.compactNeedle)) return 0
    if (name.startsWith(this.needle)) return 1
    if (compactMatch && compactName.startsWith(this.compactNeedle)) return 2
    if (name.includes(this.needle)) return 3
    if (this.tokens.length > 1 && this.tokens.every((token) => name.split(' ').some((word) => word.startsWith(token)))) return 4
    return providerMatch
  }
}
