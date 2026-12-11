import type { StreamSource } from '../models/stremio'

export interface SourceEntry {
  source: StreamSource
  key: string
  info: {
    title: string
    quality?: string
    size?: string
    seeders?: number
  }
}

const sizePattern = /\b(\d+(?:\.\d+)?)\s*(Gi?B|Mi?B)\b/i
const seederPattern = /(?:👤|👥|⬆|⇧|Seeds?)\s*[:·]?\s*(\d+)/iu
const qualities: ReadonlyArray<readonly [string, RegExp]> = [
  ['4K', /\b(?:4K|2160p|UHD)\b/i],
  ['1080p', /\b1080p\b/i],
  ['720p', /\b720p\b/i],
  ['480p', /\b480p\b/i],
  ['CAM', /\b(?:CAM|HDCAM|TS)\b/i],
]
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
    const filename = source.behaviorHints?.filename
    const [title, ...titleMeta] = source.title.split('\n').map((line) => line.trim()).filter(Boolean)
    const description = source.description ?? ''
    const label = title || (typeof filename === 'string' ? filename.split('/').at(-1)?.trim() : undefined)
      || description.split('\n')[0].trim() || source.name.split('\n')[0]
    const metadata = [label, ...titleMeta, description].join(' ')
    const size = metadata.match(sizePattern)
    const seeders = metadata.match(seederPattern)?.[1]
      ?? [...titleMeta, ...description.split('\n')]
        .map((line) => line.match(/^\s*(\d{1,6})\s+(?=[\d.]+\s*(?:GB|MB))/i)?.[1])
        .find(Boolean)
    const quality = qualities.find(([, pattern]) => pattern.test(label))?.[0]
      ?? qualities.find(([, pattern]) => pattern.test(source.name))?.[0]
    unique.set(key, {
      source, key,
      info: {
        title: label,
        quality,
        size: size ? `${size[1]} ${size[2].toUpperCase().replace('I', '')}` : undefined,
        seeders: seeders === undefined ? undefined : Number(seeders),
      },
    })
  }
  return rankSources([...unique.values()], preferred)
}
