import type { StreamSource } from '../models/stremio'
import type { ReleaseInfo } from './releaseInfo'
import { parseReleaseInfo } from './releaseInfo'

export interface SourceEntry {
  source: StreamSource
  key: string
  info: ReleaseInfo
}

const sizePattern = /\b(\d+(?:\.\d+)?)\s*(Gi?B|Mi?B)\b/i
const qualityScores: Record<string, number> = { '1080p': 5, '720p': 4, '480p': 2, '4K': 1, CAM: 0 }

export function sourceKey(source: StreamSource): string | undefined {
  if (source.infoHash?.trim()) return `${source.infoHash}/${source.fileIdx ?? -1}`
  if (source.url?.trim()) return `url:${source.url}`
}

function sizeBytes(size?: string): number {
  const match = size?.match(sizePattern)
  if (!match) return Infinity
  return Number(match[1]) * (match[2].toLowerCase().startsWith('g') ? 1_000_000_000 : 1_000_000)
}

export function rankSources(entries: readonly SourceEntry[], preferred?: string): SourceEntry[] {
  return [...entries].sort((a, b) =>
    Number(b.key === preferred) - Number(a.key === preferred)
    || Number(Boolean(b.source.url?.trim())) - Number(Boolean(a.source.url?.trim()))
    || Number(isCached(b.source)) - Number(isCached(a.source))
    || (b.info.seeders ?? 0) - (a.info.seeders ?? 0)
    || (qualityScores[b.info.quality ?? ''] ?? 3) - (qualityScores[a.info.quality ?? ''] ?? 3)
    || sizeBytes(a.info.size) - sizeBytes(b.info.size))
}

function isCached(source: StreamSource): boolean {
  const value = source.behaviorHints?.cached
  return value === true || value === 'true'
}

export function indexSources(sources: readonly StreamSource[], preferred?: string): SourceEntry[] {
  const unique = new Map<string, SourceEntry>()
  for (const source of sources) {
    const key = sourceKey(source) ?? `fallback:${source.name}|${source.title}`
    if (unique.has(key)) continue
    const fileName = sourceFileName(source)
    const info = parseReleaseInfo(source.name, source.title, source.description, fileName)
    const hasTitle = source.title.split('\n').some((line) => line.trim())
    const hasDescription = (source.description ?? '').split('\n').some((line) => line.trim())
    if (!hasTitle && !hasDescription && fileName) {
      // A Comet row with no title or description only has its torrent name; keep it whole so
      // the file stays distinguishable instead of shrinking to the movie title.
      info.title = fileName.split('/').at(-1)?.trim() || info.title
    } else if (!info.title) {
      info.title = source.name.split('\n')[0].trim()
    }
    unique.set(key, { source, key, info })
  }
  return rankSources([...unique.values()], preferred)
}

function sourceFileName(source: StreamSource): string | undefined {
  const value = source.behaviorHints?.filename
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}
