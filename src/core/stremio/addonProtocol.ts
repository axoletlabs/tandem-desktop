import type {
  AddonCatalog,
  AddonManifest,
  AddonResource,
  Episode,
  MediaType,
  MetaDetail,
  MetaPreview,
  StreamSource,
  SubtitleOption,
} from '../models/stremio'
import {
  boolAt,
  intAt,
  isObject,
  parseJsonObject,
  stringAt,
  stringList,
  stringListAt,
  textAt,
  type JsonObject,
} from './json'

export { AddonError } from './json'

const INFO_HASH = /^[a-f0-9]{40}$/
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/
const ENTITY = /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|apos|quot|lt|gt|nbsp);/g

/**
 * Pure Stremio protocol helpers. No DOM, network or Tauri types appear here, which keeps the
 * wire format covered by plain tests.
 */

/** Parses `<transport>/manifest.json`. `base` is the transport root, without a trailing slash. */
export function parseManifest(base: string, body: string): AddonManifest {
  const root = parseJsonObject(body, 'The addon sent an unreadable manifest.')
  const types = uniqueStrings(root, 'types')
  const idPrefixes = stringListAt(root, 'idPrefixes')
  const resources = parseResources(root)
  const catalogs = parseCatalogs(root)
  const rawId = stringAt(root, 'id')
  const id = rawId !== null && rawId.trim() !== '' ? rawId : base
  const rawName = stringAt(root, 'name')
  const name = rawName !== null && rawName.trim() !== '' ? rawName : id
  const hints = isObject(root['behaviorHints']) ? root['behaviorHints'] : null
  const baseUrl = base.replace(/\/+$/, '')
  const rawDescription = textAt(root, 'description')
  return {
    id,
    name: displayText(name),
    baseUrl,
    types,
    idPrefixes,
    resources,
    catalogs,
    description: rawDescription === null ? '' : displayText(rawDescription),
    logo: stringAt(root, 'logo') ?? stringAt(root, 'icon'),
    version: stringAt(root, 'version') ?? (hints === null ? null : stringAt(hints, 'version')) ?? '',
    configurable:
      boolAt(root, 'configurable') === true ||
      (hints !== null && boolAt(hints, 'configurable') === true) ||
      'config' in root,
    configurationRequired: hints !== null && boolAt(hints, 'configurationRequired') === true,
    configureUrl: `${baseUrl}/configure`,
  }
}

/**
 * Builds a protocol URL: `<base>/<resource>/<type>/<id>.json`, with catalog extras as one path
 * segment (`search=...&skip=20`), which is the shape Stremio addons expect.
 */
export function buildAddonUrl(
  base: string,
  resource: string,
  type: string,
  id: string,
  extra: Record<string, string> = {},
): string {
  let url = `${base.replace(/\/+$/, '')}/${resource}/${type}/${id}`
  const parts = Object.entries(extra)
    .filter(([, value]) => value.trim() !== '')
    .map(([key, value]) => `${key}=${encodeExtra(value)}`)
    .join('&')
  if (parts !== '') url += `/${parts}`
  return `${url}.json`
}

/** True when the manifest advertises `resourceName` with a matching type and id prefix. */
export function supportsResource(
  manifest: AddonManifest,
  resourceName: string,
  type: string,
  id = '',
): boolean {
  const resource = manifest.resources.find((entry) => entry.name === resourceName)
  if (resource === undefined) return false
  const resourceTypes = resource.types.length > 0 ? resource.types : manifest.types
  if (!matchesType(resourceTypes, type)) return false
  // Catalog IDs (top/year/...) are unrelated to the addon's media ID prefixes (tt...).
  if (resourceName === 'catalog') return true
  const prefixes = resource.idPrefixes.length > 0 ? resource.idPrefixes : manifest.idPrefixes
  return prefixes.length === 0 || prefixes.some((prefix) => id.startsWith(prefix))
}

/** The manifest's catalog declaration for a type and catalog id, if it has one. */
export function findCatalog(manifest: AddonManifest, type: string, catalogId: string): AddonCatalog | null {
  return manifest.catalogs.find((catalog) => catalog.type === type && catalog.id === catalogId) ?? null
}

/** The catalog takes a `search` extra. */
export function catalogSupportsSearch(catalog: AddonCatalog): boolean {
  return catalog.extraSupported.includes('search')
}

/** The catalog cannot be called without an extra the app has no control for. */
export function catalogRequiresExtras(catalog: AddonCatalog): boolean {
  return catalog.extraRequired.length > 0
}

/**
 * True when the catalog can be shown as-is. `skip` is paging, not a filter, so a catalog that
 * only supports it (and requires nothing) is a plain "popular" row. Anything else needs a
 * parameter this app does not have a control for, so it is not a rail.
 */
export function isPlainCatalog(catalog: AddonCatalog): boolean {
  return catalog.extraRequired.length === 0 && catalog.extraSupported.every((extra) => extra === 'skip')
}

/** Parses a catalog response into poster items, de-duplicating by type and id. */
export function parseCatalog(body: string, fallbackType: MediaType = 'movie'): MetaPreview[] {
  const root = parseJsonObject(body, 'The addon sent an unreadable catalog.')
  const metas = Array.isArray(root['metas']) ? root['metas'] : []
  const seen = new Set<string>()
  const out: MetaPreview[] = []
  for (const element of metas) {
    if (!isObject(element)) continue
    const item = toMetaDetail(element, fallbackType, false)
    if (item === null) continue
    const key = `${item.type}|${item.id}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(toPreview(item))
  }
  return out
}

/** Parses a metadata response. Returns null for a document without a usable id and name. */
export function parseMeta(body: string, fallbackType: MediaType = 'movie'): MetaDetail | null {
  const parsed = parseJsonObject(body, 'The addon sent an unreadable response.')
  const meta = isObject(parsed['meta']) ? parsed['meta'] : parsed
  return toMetaDetail(meta, fallbackType, true)
}

/** Parses a stream response, keeping playable torrents and http links only. */
export function parseStreams(body: string): StreamSource[] {
  const root = parseJsonObject(body, 'The addon sent an unreadable stream.')
  const streams = Array.isArray(root['streams']) ? root['streams'] : []
  const seen = new Set<string>()
  const out: StreamSource[] = []
  for (const element of streams) {
    if (!isObject(element)) continue
    const rawHash = textAt(element, 'infoHash')
    const infoHash =
      rawHash === null || !INFO_HASH.test(rawHash.trim().toLowerCase()) ? null : rawHash.trim().toLowerCase()
    const rawUrl = stringAt(element, 'url') ?? stringAt(element, 'externalUrl')
    const url =
      rawUrl !== null && /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : null
    if (infoHash === null && url === null) continue
    const fileIdx = intAt(element, 'fileIdx')
    const key = infoHash !== null ? `h:${infoHash}:${fileIdx ?? -1}` : `u:${url}`
    if (seen.has(key)) continue
    seen.add(key)
    const name = stringAt(element, 'name')
    out.push({
      name: name !== null && name.trim() !== '' ? name : 'Source',
      title: stringAt(element, 'title') ?? '',
      description: textAt(element, 'description'),
      infoHash,
      fileIdx: fileIdx !== null && fileIdx >= 0 ? fileIdx : null,
      url,
      sources: stringListAt(element, 'sources'),
      behaviorHints: isObject(element['behaviorHints']) ? element['behaviorHints'] : null,
      ...(Array.isArray(element['subtitles']) ? { subtitles: subtitleList(element['subtitles']) } : {}),
    })
  }
  return out
}

/** `{ subtitles: [{ id, url, lang }] }`; inline-`data` subtitles are not supported. */
export function parseSubtitles(body: string): SubtitleOption[] {
  const root = parseJsonObject(body, 'The addon sent an unreadable subtitle list.')
  return subtitleList(Array.isArray(root['subtitles']) ? root['subtitles'] : [])
}

function subtitleList(list: readonly unknown[]): SubtitleOption[] {
  const seen = new Set<string>()
  const out: SubtitleOption[] = []
  for (const element of list) {
    if (!isObject(element)) continue
    const rawUrl = stringAt(element, 'url')
    const url = rawUrl !== null && /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : null
    if (url === null || seen.has(url)) continue
    seen.add(url)
    const rawLang = stringAt(element, 'lang')
    const lang = rawLang !== null && rawLang.trim() !== '' ? rawLang.trim() : 'Unknown'
    out.push({ id: url, url, lang: displayText(lang), addon: '' })
  }
  return out
}

/**
 * Players pick a decoder from the MIME type, and addon subtitle URLs are plain files, so the
 * extension is the only reliable signal. Unknown extensions are treated as SubRip, which is
 * by far the most common thing a subtitle addon returns.
 */
export function subtitleMimeType(url: string): string {
  const path = url.split('?')[0]?.split('#')[0]?.toLowerCase() ?? ''
  if (path.endsWith('.vtt')) return 'text/vtt'
  if (path.endsWith('.ass') || path.endsWith('.ssa')) return 'text/x-ssa'
  if (path.endsWith('.ttml') || path.endsWith('.dfxp')) return 'application/ttml+xml'
  return 'application/x-subrip'
}

function parseResources(root: JsonObject): AddonResource[] {
  const array = Array.isArray(root['resources']) ? root['resources'] : []
  const out: AddonResource[] = []
  for (const element of array) {
    if (typeof element === 'string') {
      if (element.trim() !== '') out.push({ name: element, types: [], idPrefixes: [] })
    } else if (isObject(element)) {
      const name = stringAt(element, 'name')
      if (name === null) continue
      out.push({
        name,
        types: uniqueStrings(element, 'types'),
        idPrefixes: stringListAt(element, 'idPrefixes'),
      })
    }
  }
  return out
}

function parseCatalogs(root: JsonObject): AddonCatalog[] {
  const array = Array.isArray(root['catalogs']) ? root['catalogs'] : []
  const out: AddonCatalog[] = []
  for (const element of array) {
    if (!isObject(element)) continue
    const type = stringAt(element, 'type')
    const id = stringAt(element, 'id')
    if (type === null || id === null) continue
    const supported = new Set<string>()
    const required = new Set<string>()
    const options: Record<string, string[]> = {}
    for (const name of stringListAt(element, 'extraSupported')) supported.add(name)
    for (const name of stringListAt(element, 'extraRequired')) {
      supported.add(name)
      required.add(name)
    }
    const extras = Array.isArray(element['extra']) ? element['extra'] : []
    for (const extra of extras) {
      if (typeof extra === 'string') {
        supported.add(extra)
      } else if (isObject(extra)) {
        const extraName = stringAt(extra, 'name')
        if (extraName === null) continue
        supported.add(extraName)
        if (boolAt(extra, 'isRequired') === true) required.add(extraName)
        const values = stringList(Array.isArray(extra['options']) ? extra['options'] : [])
        if (values.length > 0) options[extraName] = values
      }
    }
    const rawName = stringAt(element, 'name')
    out.push({
      type,
      id,
      name: rawName !== null && rawName.trim() !== '' ? rawName : id,
      extraSupported: [...supported],
      extraRequired: [...required],
      extraOptions: options,
    })
  }
  return out
}

function toMetaDetail(raw: JsonObject, fallbackType: MediaType, includeEpisodes: boolean): MetaDetail | null {
  const id = stringAt(raw, 'id') ?? stringAt(raw, 'imdb_id')
  if (id === null) return null
  const rawName = stringAt(raw, 'name')
  const name = rawName === null ? '' : rawName.trim()
  if (name === '') return null
  const rawType = stringAt(raw, 'type')
  const type: MediaType = rawType === 'movie' ? 'movie' : rawType === 'series' ? 'series' : fallbackType === 'series' ? 'series' : 'movie'
  const trailers = parseTrailers(raw)
  const genres = stringListAt(raw, 'genres')
  const genreSource = genres.length > 0 ? genres : stringListAt(raw, 'genre')
  const rawDescription = textAt(raw, 'description')
  return {
    id,
    type,
    name: displayText(name),
    poster: nonBlank(stringAt(raw, 'poster')),
    background: nonBlank(stringAt(raw, 'background')),
    description: rawDescription === null ? null : displayText(rawDescription),
    releaseInfo: textAt(raw, 'releaseInfo') ?? textAt(raw, 'year'),
    imdbRating: textAt(raw, 'imdbRating'),
    runtime: textAt(raw, 'runtime'),
    genres: genreSource.map(displayText),
    cast: stringListAt(raw, 'cast').map(displayText),
    director: stringListAt(raw, 'director').map(displayText),
    trailer: trailers[0] ?? null,
    videos: includeEpisodes ? parseEpisodes(id, raw) : [],
    alternateTrailers: trailers.length > 1 ? trailers.slice(1) : [],
    logo: nonBlank(stringAt(raw, 'logo')),
  }
}

function toPreview(detail: MetaDetail): MetaPreview {
  return {
    id: detail.id,
    type: detail.type,
    name: detail.name,
    poster: detail.poster,
    background: detail.background,
    description: detail.description,
    releaseInfo: detail.releaseInfo,
    imdbRating: detail.imdbRating,
    runtime: detail.runtime,
    genres: detail.genres,
    trailer: detail.trailer,
  }
}

/**
 * Cinemeta advertises trailers as `[{ "source": "yt:VIDEOID", "type": "Trailer" }]`, and a
 * few skinned catalogs use `trailerStreams: [{ "ytId": "VIDEOID" }]`. Keep both in
 * preference order so the player can recover from a removed or restricted upload.
 */
function parseTrailers(raw: JsonObject): string[] {
  const out: string[] = []
  const trailers = Array.isArray(raw['trailers']) ? raw['trailers'] : []
  for (const element of trailers) {
    if (!isObject(element)) continue
    const type = stringAt(element, 'type')
    if (type !== null && type.toLowerCase() !== 'trailer') continue
    const id = youtubeId(stringAt(element, 'source'))
    if (id !== null) out.push(id)
  }
  const streams = Array.isArray(raw['trailerStreams']) ? raw['trailerStreams'] : []
  for (const element of streams) {
    if (!isObject(element)) continue
    const id = youtubeId(stringAt(element, 'ytId'))
    if (id !== null) out.push(id)
  }
  return [...new Set(out)]
}

function youtubeId(value: string | null): string | null {
  if (value === null) return null
  let clean = value.trim()
  if (clean.toLowerCase().startsWith('yt:')) clean = clean.slice(3).trim()
  return YOUTUBE_ID.test(clean) ? clean : null
}

function parseEpisodes(metaId: string, raw: JsonObject): Episode[] {
  const array = Array.isArray(raw['videos']) ? raw['videos'] : []
  const seen = new Set<string>()
  const out: Episode[] = []
  for (const element of array) {
    if (!isObject(element)) continue
    const season = intAt(element, 'season')
    if (season === null) continue
    const number = intAt(element, 'number') ?? intAt(element, 'episode')
    if (number === null) continue
    if (season < 1) continue
    const id = stringAt(element, 'id') ?? `${metaId}:${season}:${number}`
    if (seen.has(id)) continue
    seen.add(id)
    const rawTitle = stringAt(element, 'name')
    const title = rawTitle !== null && rawTitle.trim() !== '' ? rawTitle.trim() : `Episode ${number}`
    const rawOverview = textAt(element, 'overview')
    out.push({
      id,
      title: displayText(title),
      season,
      episode: number,
      overview: rawOverview === null ? null : displayText(rawOverview),
      thumbnail: stringAt(element, 'thumbnail'),
      released: textAt(element, 'released') ?? textAt(element, 'firstAired'),
    })
  }
  out.sort((a, b) => a.season - b.season || a.episode - b.episode)
  return out
}

function matchesType(available: string[], type: string): boolean {
  return available.length === 0 || available.includes('all') || available.includes(type)
}

function uniqueStrings(object: JsonObject, key: string): string[] {
  return [...new Set(stringListAt(object, key))]
}

function nonBlank(value: string | null): string | null {
  return value !== null && value.trim() !== '' ? value : null
}

/** Values are already URI-safe; this mirrors Java's URLEncoder, which encodes `!'()*~`. */
function encodeExtra(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*~]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

/** Cinemeta sometimes HTML-encodes display names even though the response is JSON. */
function displayText(value: string): string {
  return value.replace(ENTITY, (match: string, entity: string): string => {
    switch (entity) {
      case 'amp':
        return '&'
      case 'apos':
        return "'"
      case 'quot':
        return '"'
      case 'lt':
        return '<'
      case 'gt':
        return '>'
      case 'nbsp':
        return '\u00a0'
      default: {
        const point = entity.toLowerCase().startsWith('#x')
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10)
        const valid =
          Number.isInteger(point) &&
          point > 0 &&
          point <= 0x10ffff &&
          !(point >= 0xd800 && point <= 0xdfff)
        return valid ? String.fromCodePoint(point) : match
      }
    }
  })
}
