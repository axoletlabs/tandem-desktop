/**
 * The Stremio wire models Tandem reads, ported from the Android `MediaItem`/`StreamOption`/
 * manifest models. Field names follow the Android model, not the JSON document: parsers in
 * `src/core/stremio` translate the wire shape once, and the rest of the app never sees `null`
 * versus `undefined` ambiguity.
 */

/** The two media kinds Tandem browses. Other manifest types (`anime`, `all`) are kept as strings. */
export type MediaType = 'movie' | 'series'

/** One episode of a series, from `meta.videos`. */
export type Episode = {
  id: string
  title: string
  season: number
  episode: number
  overview: string | null
  thumbnail: string | null
  released: string | null
}

/** A catalog entry: everything a poster card and a rails row need. */
export type MetaPreview = {
  id: string
  type: MediaType
  name: string
  poster: string | null
  background: string | null
  description: string | null
  releaseInfo: string | null
  imdbRating: string | null
  runtime: string | null
  genres: string[]
  /** First YouTube trailer ID, also stored in older catalog entries. */
  trailer: string | null
}

/** A full metadata document, from `meta`. Adds the detail page's fields to the preview. */
export type MetaDetail = MetaPreview & {
  cast: string[]
  director: string[]
  logo: string | null
  videos: Episode[]
  alternateTrailers: string[]
}

/** One source from a `stream` response. A torrent has `infoHash`, a direct link has `url`. */
export type StreamSource = {
  name: string
  title: string
  description: string | null
  infoHash: string | null
  fileIdx: number | null
  url: string | null
  sources: string[]
  behaviorHints: Record<string, unknown> | null
  subtitles?: SubtitleOption[]
}

/** One subtitle track an addon offers. `id` is the URL, so a pick survives a re-prepare. */
export type SubtitleOption = {
  id: string
  url: string
  lang: string
  addon: string
}

/** A resource entry from a manifest. Resource entries may be a bare name or this object. */
export type AddonResource = {
  name: string
  types: string[]
  idPrefixes: string[]
}

/** A catalog declaration from a manifest: what a rail would call and which extras it takes. */
export type AddonCatalog = {
  type: string
  id: string
  name: string
  extraSupported: string[]
  extraRequired: string[]
  extraOptions: Record<string, string[]>
}

/**
 * The part of a manifest the app uses. The protocol is capability-driven: a resource is only
 * called when its `types` and `idPrefixes` match the requested row.
 */
export type AddonManifest = {
  id: string
  name: string
  baseUrl: string
  types: string[]
  idPrefixes: string[]
  resources: AddonResource[]
  catalogs: AddonCatalog[]
  description: string
  logo: string | null
  version: string
  /** The addon ships its own configuration page at `<transport>/configure`. */
  configurable: boolean
  /** It cannot be used until that page has been visited once. */
  configurationRequired: boolean
  /** `<transport>/configure`, the page the addon itself publishes. */
  configureUrl: string
}
