/** A failure the UI can show verbatim. */
export class EngineError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause })
    this.name = 'EngineError'
  }
}

/** One entry from a torrent's file list, with the torrent-wide index preserved. */
export type TorrentFileEntry = {
  index: number
  name: string
  path: string
  length: number
  isPad?: boolean
}

const VIDEO_EXTENSIONS = new Set([
  'mkv', 'mp4', 'm4v', 'avi', 'mov', 'webm', 'ts', 'm2ts', 'mts',
  'mpg', 'mpeg', 'wmv', 'flv', 'ogv', 'divx', 'vob',
])

/**
 * Picks the file a player should open. An explicit addon index always wins; a missing index is
 * resolved to the largest plausible video instead of silently becoming file 0.
 */
export function pickFile(
  files: readonly TorrentFileEntry[],
  requested?: number | null,
  requestedName?: string | null,
  guessed?: number | null,
): number | undefined {
  if (files.length === 0) return undefined

  if (requested !== undefined && requested !== null) {
    const match = files.find((file) => file.index === requested && file.length > 0 && !file.isPad)
    if (match) return match.index
  }
  if (guessed !== undefined && guessed !== null) {
    const match = files.find((file) => file.index === guessed && file.length > 0 && !file.isPad)
    if (match) return match.index
  }

  const cleanedName = requestedName?.trim() || undefined
  if (cleanedName !== undefined) {
    const needle = cleanedName.toLowerCase()
    const exact = files.filter((file) => file.length > 0 && !file.isPad && (
      equalsIgnoreCase(file.name, cleanedName)
      || equalsIgnoreCase(file.path, cleanedName)
      || equalsIgnoreCase(baseName(file.path), cleanedName)
    ))
    const exactMatch = largest(exact)
    if (exactMatch) return exactMatch.index

    if (needle.length >= 3) {
      const contains = files.filter((file) => file.length > 0 && !file.isPad
        && (file.name.toLowerCase().includes(needle) || file.path.toLowerCase().includes(needle)))
      const containsMatch = largest(contains)
      if (containsMatch) return containsMatch.index
    }
  }

  const candidates = files.filter((file) => file.length > 0 && !file.isPad)
  if (candidates.length === 0) return undefined

  const videos = candidates.filter((file) => isVideo(file.path) || isVideo(file.name))
  const preferred = videos.filter((file) => !looksLikeSample(file.path))
  const pool = preferred.length > 0 ? preferred : videos.length > 0 ? videos : candidates
  return largest(pool)?.index
}

export function isVideo(name: string): boolean {
  const dot = name.lastIndexOf('.')
  const extension = dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
  return VIDEO_EXTENSIONS.has(extension)
}

function looksLikeSample(path: string): boolean {
  const lower = path.toLowerCase()
  return lower.includes('sample') || lower.includes('trailer')
}

function baseName(path: string): string {
  const slash = path.lastIndexOf('/')
  const afterSlash = slash < 0 ? path : path.slice(slash + 1)
  const backslash = afterSlash.lastIndexOf('\\')
  return backslash < 0 ? afterSlash : afterSlash.slice(backslash + 1)
}

function equalsIgnoreCase(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase()
}

function largest(files: readonly TorrentFileEntry[]): TorrentFileEntry | undefined {
  let best: TorrentFileEntry | undefined
  for (const file of files) {
    if (!best || file.length > best.length) best = file
  }
  return best
}
