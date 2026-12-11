/**
 * Turns a Torrentio-style release string into the handful of attributes a person actually
 * decides on: title, year, quality, HDR, audio, size and seeders. The raw name stays available
 * for the details line, but the row never leads with it.
 *
 * Ported from the Android `ReleaseInfo`/`ReleaseInfoParser` so both clients read a release the
 * same way.
 */
export type ReleaseInfo = {
  title: string
  year?: string
  /** `4K`, `1080p`, `720p`, `480p`, or absent when the name carries no resolution. */
  quality?: string
  /** `DV`, `HDR10+`, `HDR`, or a combination such as `DV · HDR`. */
  vision?: string
  audio?: string
  codec?: string
  /** `BluRay`, `WEB-DL`, `HDTV`, … */
  source?: string
  size?: string
  seeders?: number
  languages: string[]
  /** What Torrentio calls the provider, e.g. `EXT`, `1337x`, `Torrentio`. */
  provider?: string
  /** Everything after the title/year in the release name, for a quiet second line. */
  detail: string
  /** True when the release advertises a high dynamic range master. */
  isHdr: boolean
}

const SPACE_RUN = /\s+/
const YEAR = /\b(19[5-9]\d|20[0-4]\d)\b/
const SIZE = /\b(\d+(?:\.\d+)?\s?(?:GB|GiB|MB|MiB))\b/i
const SEEDERS = /(?:👤|👥|⬆|⇧|Seeds?)\s*[:·]?\s*(\d+)/i
const BARE_LEADING_COUNT = /^\s*(\d{1,6})\s+(?=[\d.]+\s?(?:GB|MB))/i
const LANGUAGE_TAG = /\b(HINDI|HIN|TAMIL|TAM|TELUGU|TEL|MALAYALAM|MAL|KANNADA|KAN|BENGALI|BEN|PUNJABI|PAN|MARATHI|GUJARATI|ENG|ENGLISH|FRENCH|FRE|SPANISH|SPA|GERMAN|GER|ITALIAN|ITA|PORTUGUESE|POR|RUSSIAN|RUS|JAPANESE|JPN|KOREAN|KOR|CHINESE|CHI|ARABIC|ARA)\b/i
const MULTI = /\bMULTI\b|\bDUAL\b/i

/** `[TORRENT🔴]` at the front of a Comet/Torrentio name line. */
const ADDON_TAG = /\[[^\]]*]/
const TRAILING_QUALITY = /\s*\b(?:4K|2160p|1080p|720p|480p|CAM)\b\s*$/i

const BRACKETS = /[()[\]{}]/
const TRAILING_PAREN = /\s*\(\s*$/
// Matches UTF-16 code units, like the Android pattern: an emoji is two surrogate matches.
// eslint-disable-next-line no-misleading-character-class -- deliberate code-unit match
const GLYPHS = /[\u2600-\u27BF\uFE0F\uD83C-\uDBFF\uDC00-\uDFFF]/
const PIPES = /\s*[|]\s*/
const SEPARATORS = /(?:\s*·\s*)+/

type Pattern = readonly [string, RegExp]

// Order matters: the longest spelling wins so "HDR10+" never reads as "HDR".
const VISION: readonly Pattern[] = [
  ['DV HDR10+', /\b(?:DV|DoVi|Dolby[ .]?Vision)\b.*\bHDR10\+|\bHDR10\+.*\b(?:DV|DoVi|Dolby[ .]?Vision)\b/i],
  ['DV · HDR', /\b(?:DV|DoVi|Dolby[ .]?Vision)\b.*\bHDR(?:10)?\b/i],
  ['HDR10+', /\bHDR10\+/i],
  ['DV', /\b(?:DV|DoVi|Dolby[ .]?Vision)\b/i],
  ['HDR', /\bHDR(?:10)?\b/i],
]

const AUDIO: readonly Pattern[] = [
  ['DTS-HD 7.1', /\bDTS[- .]?HD(?:[ .]?MA)?[ .]?7[ .]1\b/i],
  ['DTS-HD 5.1', /\bDTS[- .]?HD(?:[ .]?MA)?[ .]?5[ .]1\b/i],
  ['DTS-HD', /\bDTS[- .]?HD(?:[ .]?MA)?\b/i],
  ['TrueHD', /\bTrueHD\b/i],
  ['Atmos', /\bAtmos\b/i],
  ['DD+ 7.1', /\bDDP[ .]?7[ .]1|\bDD\+[ .]?7[ .]1/i],
  ['DD+ 5.1', /\bDDP[ .]?5[ .]1|\bDD\+[ .]?5[ .]1/i],
  ['DD 5.1', /\bDD[ .]?5[ .]1|\bAC-?3\b/i],
  ['AAC 5.1', /\bAAC[ .]?5[ .]1/i],
  ['AAC', /\bAAC\b/i],
]

const SOURCE: readonly Pattern[] = [
  ['BluRay', /\bUHD[ .]?Blu-?ray\b|\bBlu-?ray\b|\bBDRip\b|\bBRRip\b/i],
  ['WEB', /\bWEB-?DL\b|\bWEBRip\b|\bWEB\b/i],
  ['HDTV', /\bHDTV\b|\bHDTS\b|\bDVDRip\b/i],
]

const CODEC: readonly Pattern[] = [
  ['HEVC', /\b[xh][ .]?265\b|\bHEVC\b/i],
  ['H.264', /\b[xh][ .]?264\b|\bAVC\b/i],
  ['AV1', /\bAV1\b/i],
]

const QUALITY: readonly Pattern[] = [
  ['4K', /\b2160p\b|\b4K\b|\bUHD\b/i],
  ['1080p', /\b1080p\b/i],
  ['720p', /\b720p\b/i],
  ['480p', /\b480p\b/i],
  ['CAM', /\bCAM\b|\bHDCAM\b|\bTS\b/i],
]

/**
 * @param streamName an addon's `name`, usually "[TORRENT🔴] Comet 1080p" or "Torrentio\n4k".
 * @param title the addon's `title`: the release name plus a meta line, or empty.
 * @param description fallback release name and the meta line (Comet keeps both here).
 * @param fileName `behaviorHints.filename`, the real torrent name when the addon sets it.
 */
export function parseReleaseInfo(
  streamName: string,
  title: string,
  description?: string | null,
  fileName?: string | null,
): ReleaseInfo {
  const nameLine = streamName.split('\n')[0]?.trim() ?? ''
  const provider = providerOf(nameLine)

  const titleLines = splitLines(title)
  const descriptionLines = splitLines(description ?? '')
  const fileRelease = basename(fileName)
  const descriptionRelease = cleanDescriptionLine(descriptionLines[0])

  // A stream title wins; otherwise the torrent's own filename, otherwise the first line
  // of the description (Comet's only release name). This keeps the row from leading blank.
  const release = titleLines[0] ?? fileRelease ?? descriptionRelease ?? ''
  const usedDescriptionAsRelease = titleLines.length === 0 && fileRelease === undefined
    && descriptionRelease !== undefined && release === descriptionRelease
  const rawMeta = [
    ...titleLines.slice(1),
    ...(usedDescriptionAsRelease ? descriptionLines.slice(1) : descriptionLines),
  ].join(' · ')

  const haystack = `${release} · ${rawMeta}`
  const seeders = findInt(SEEDERS, haystack)
    ?? toInt(BARE_LEADING_COUNT.exec(rawMeta)?.[1])
    ?? toInt(BARE_LEADING_COUNT.exec(haystack)?.[1])

  const size = SIZE.exec(haystack)?.[1]
    ?.replace(SPACE_RUN, ' ')
    .toUpperCase()
    .replaceAll('GIB', 'GB')
    .replaceAll('MIB', 'MB')

  const parsedTitle = cleanTitle(release)
  const vision = firstMatch(VISION, release)

  return {
    title: parsedTitle,
    year: YEAR.exec(release)?.[0],
    quality: firstMatch(QUALITY, release) ?? firstMatch(QUALITY, streamName),
    vision,
    audio: firstMatch(AUDIO, release),
    codec: firstMatch(CODEC, release),
    source: firstMatch(SOURCE, release),
    size,
    seeders,
    languages: languagesOf(release),
    provider,
    detail: detailOf(release, parsedTitle),
    isHdr: vision !== undefined,
  }
}

/**
 * "[TORRENT🔴] Comet 1080p" and "Torrentio\n4k" both mean the addon is called Comet or
 * Torrentio; the tag and resolution are decoration, not part of the provider name.
 */
function providerOf(nameLine: string): string | undefined {
  const cleaned = trimAny(
    nameLine
      .replace(global(ADDON_TAG), ' ')
      .replace(global(TRAILING_QUALITY), '')
      .replace(global(SPACE_RUN), ' ')
      .trim(),
    '-·|:',
  ).trim()
  return cleaned || undefined
}

/** Everything else in the release name, minus the title and what the row shows as chips. */
function detailOf(release: string, title: string): string {
  let text = release
  if (title) {
    const at = text.toLowerCase().indexOf(title.toLowerCase())
    if (at >= 0) text = text.slice(at + title.length)
  }
  for (const regex of [YEAR, SIZE]) text = text.replace(global(regex), ' ')
  for (const group of [VISION, AUDIO, SOURCE, CODEC, QUALITY]) {
    for (const [, regex] of group) text = text.replace(global(regex), ' ')
  }
  return trimAny(
    text
      .replace(global(BRACKETS), ' ')
      .replaceAll('.', ' ')
      .replaceAll('_', ' ')
      .replace(global(SPACE_RUN), ' ')
      .trim(),
    '-–·',
  ).trim()
}

function cleanTitle(release: string): string {
  // Keep the words before the first hard attribute token; release names are space or dot
  // separated, so a dot becomes a space and the title reads naturally.
  const stops = [YEAR, QUALITY[0][1], QUALITY[1][1], VISION[0][1]]
    .map((regex) => release.search(regex))
    .filter((index) => index > 0)
  const stop = stops.length > 0 ? Math.min(...stops) : release.length
  const title = trimAny(
    release.slice(0, stop)
      .replaceAll('.', ' ')
      .replaceAll('_', ' ')
      .replace(global(TRAILING_PAREN), '')
      .replace(global(BRACKETS), ' ')
      .replace(global(SPACE_RUN), ' ')
      .trim(),
    '-–·',
  ).trim()
  return title || release.trim()
}

const LANGUAGE_NAMES: Record<string, string> = {
  ENGLISH: 'EN', HINDI: 'HI', FRENCH: 'FR', SPANISH: 'ES', GERMAN: 'DE', ITALIAN: 'IT',
  PORTUGUESE: 'PT', RUSSIAN: 'RU', JAPANESE: 'JA', KOREAN: 'KO', CHINESE: 'ZH', ARABIC: 'AR',
}

function languagesOf(release: string): string[] {
  const found = findAll(release, LANGUAGE_TAG).map((match) => match[0].toUpperCase())
  if (MULTI.test(release)) found.unshift('Multi')
  return [...new Set(found.map((tag) => LANGUAGE_NAMES[tag] ?? tag))].slice(0, 3)
}

/** Torrentio decorates meta with colour emoji that fight the monochrome type. */
export function stripGlyphs(text: string): string {
  return trimAny(
    text
      .replace(global(GLYPHS), ' ')
      .replace(global(SPACE_RUN), ' ')
      .replace(global(PIPES), ' · ')
      .replace(global(SEPARATORS), ' · ')
      .trim(),
    '·',
  ).trim()
}

function cleanDescriptionLine(line: string | undefined): string | undefined {
  if (line === undefined) return undefined
  const cleaned = stripGlyphs(line)
  return cleaned || undefined
}

function basename(fileName?: string | null): string | undefined {
  const value = fileName?.split('/').at(-1)?.trim()
  return value || undefined
}

function splitLines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean)
}

function firstMatch(patterns: readonly Pattern[], text: string): string | undefined {
  return patterns.find(([, regex]) => regex.test(text))?.[0]
}

function findInt(pattern: RegExp, text: string): number | undefined {
  return toInt(pattern.exec(text)?.[1])
}

function toInt(value: string | undefined): number | undefined {
  return value === undefined ? undefined : Number.parseInt(value, 10)
}

function findAll(text: string, pattern: RegExp): RegExpExecArray[] {
  return [...text.matchAll(global(pattern))]
}

function global(pattern: RegExp): RegExp {
  return pattern.global ? pattern : new RegExp(pattern.source, `${pattern.flags}g`)
}

/** `String.trim(vararg chars)` keeps trimming either end, like the Android call sites. */
function trimAny(text: string, chars: string): string {
  let start = 0
  let end = text.length
  while (start < end && chars.includes(text[start])) start += 1
  while (end > start && chars.includes(text[end - 1])) end -= 1
  return text.slice(start, end)
}
