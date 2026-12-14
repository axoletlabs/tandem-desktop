import type { AddonManifest } from '../models/stremio'
import { addonOrigins } from './defaultAddons'
import { parseManifest } from './addonProtocol'
import { responseBody, type HttpTransport } from './httpTransport'
import { AddonError, isObject, parseUrl, stringAt, type JsonObject } from './json'

export { AddonError } from './json'

/**
 * Install-time addon handling: the URL shapes people paste, the community list, the account
 * descriptor and the manifest fetch. The pure rules are kept here so they stay testable without
 * storage; the installed set itself belongs to the addon store.
 */

/** The two addons the app ships with: Cinemeta for catalogs, Torrentio for sources. */
export const CINEMETA_ADDON_URL = addonOrigins.cinemeta
export const TORRENTIO_ADDON_URL = addonOrigins.torrentio

export const ADDON_HUB_URL = 'https://api.strem.io/addonscollection.json'
export const ADDON_INSTALL_TIMEOUT_MS = 20_000
export const ADDON_HUB_TIMEOUT_MS = 25_000

/** One installed addon, persisted with the manifest exactly as the addon served it. */
export type InstalledAddon = {
  transportUrl: string
  manifestJson: string
  enabled: boolean
  addedAt: number
  /** Resource names known at install time, so a request never fetches an unrelated manifest. */
  resources: string[]
}

/** The community list entry, before it is installed. */
export type AddonHubEntry = {
  transportUrl: string
  manifestJson: string
  name: string
  description: string
  logo: string | null
  types: string[]
  installed: boolean
}

/** The addon collection entry in Stremio's own descriptor shape, for `addonCollectionSet`. */
export type AddonDescriptor = {
  transportUrl: string
  transportName: string
  manifest: JsonObject
}

/** A remote descriptor as it arrives from JSON: fields are unvalidated. */
export type RemoteAddon = {
  transportUrl?: unknown
  manifest?: unknown
}

/**
 * Accepts a bare host, a manifest URL, a `stremio://` link and a `/configure` URL, because that
 * is what addon sites and the Stremio apps actually hand people. Returns the transport root.
 */
export function normalizeAddonUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  let withScheme: string
  if (/^stremio:\/\//i.test(trimmed)) {
    withScheme = `https://${trimmed.slice('stremio://'.length)}`
  } else if (/^https?:\/\//i.test(trimmed)) {
    withScheme = trimmed
  } else if (trimmed.includes('.') && !trimmed.includes(' ') && !trimmed.includes('://')) {
    // A host users copy from an addon site ("torrentio.strem.fun") is a link too.
    withScheme = `https://${trimmed}`
  } else {
    return null
  }
  let base = (withScheme.split('?')[0] ?? '').split('#')[0] ?? ''
  base = base.replace(/\/+$/, '')
  for (const suffix of ['/manifest.json', '/configure']) {
    if (base.toLowerCase().endsWith(suffix)) {
      base = base.slice(0, -suffix.length).replace(/\/+$/, '')
    }
  }
  const parsed = parseUrl(base)
  if (!parsed || parsed.username || parsed.password) return null
  return base
}

/** True when the transport is one of the two addons the app cannot do without. */
export function isCoreAddon(transportUrl: string): boolean {
  return (
    transportUrl.toLowerCase() === CINEMETA_ADDON_URL.toLowerCase() ||
    transportUrl.toLowerCase() === TORRENTIO_ADDON_URL.toLowerCase()
  )
}

/**
 * The community list, filtered to what Tandem can actually use: an addon that browses films or
 * series and that has a readable manifest. Everything else would be a row that never answers.
 */
export function parseAddonHub(body: string, installed: Iterable<string>): AddonHubEntry[] {
  let root: unknown
  try {
    root = JSON.parse(body) as unknown
  } catch (error) {
    throw new AddonError('The addon list came back unreadable.', { cause: error })
  }
  let array: unknown[] | null = null
  if (Array.isArray(root)) {
    array = root
  } else if (isObject(root) && Array.isArray(root['addons'])) {
    array = root['addons']
  }
  if (array === null) throw new AddonError('The addon list came back unreadable.')
  const known = new Set<string>()
  for (const transportUrl of installed) known.add(transportUrl.toLowerCase())
  const entries: AddonHubEntry[] = []
  const seen = new Set<string>()
  for (const element of array) {
    if (!isObject(element)) continue
    const raw = stringAt(element, 'transportUrl')
    if (raw === null) continue
    const base = normalizeAddonUrl(raw)
    if (base === null) continue
    const key = base.toLowerCase()
    if (seen.has(key)) continue
    const manifest = element['manifest']
    if (!isObject(manifest)) continue
    let parsed: AddonManifest
    try {
      parsed = parseManifest(base, JSON.stringify(manifest))
    } catch {
      continue
    }
    // The hub carries anime and "other" addons too; Tandem browses films and series.
    if (!parsed.types.some((type) => type === 'movie' || type === 'series' || type === 'all')) continue
    seen.add(key)
    entries.push({
      transportUrl: base,
      manifestJson: JSON.stringify(manifest),
      name: parsed.name,
      description: parsed.description,
      logo: parsed.logo,
      types: [...parsed.types].sort(),
      installed: known.has(key),
    })
  }
  entries.sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0))
  return entries
}

/**
 * The addon collection in Stremio's own descriptor shape. The manifest is passed through as the
 * addon served it, so a field Tandem does not understand still round-trips to the account.
 */
export function addonDescriptors(list: readonly InstalledAddon[]): AddonDescriptor[] {
  return list.map((addon) => {
    const fallback: JsonObject = {
      id: addon.transportUrl,
      name: addon.transportUrl,
      resources: [],
      types: [],
    }
    let manifest = fallback
    try {
      const parsed = JSON.parse(addon.manifestJson) as unknown
      if (isObject(parsed)) manifest = parsed
    } catch {
      // A broken stored manifest still needs a descriptor the account can carry.
    }
    return {
      transportUrl: `${addon.transportUrl}/manifest.json`,
      transportName: 'http',
      manifest,
    }
  })
}

/** The parsed manifest of an installed addon, or null when the stored document is unusable. */
export function installedManifest(addon: InstalledAddon): AddonManifest | null {
  if (addon.manifestJson.trim() === '') return null
  try {
    return parseManifest(addon.transportUrl, addon.manifestJson)
  } catch {
    return null
  }
}

/** True when this addon advertises the resource; the stored hint covers a missing manifest. */
export function addonProvides(addon: InstalledAddon, resource: string): boolean {
  return addon.resources.includes(resource) || installedManifest(addon)?.resources.some((entry) => entry.name === resource) === true
}

/** What the addon can actually do, in the order the UI lists it. */
export function addonCapabilities(addon: InstalledAddon): string[] {
  const names = installedManifest(addon)?.resources.map((resource) => resource.name) ?? []
  const capabilities: string[] = []
  if (names.includes('catalog')) capabilities.push('Catalogs')
  if (names.includes('meta')) capabilities.push('Details')
  if (names.includes('stream')) capabilities.push('Sources')
  if (names.includes('subtitles')) capabilities.push('Subtitles')
  return capabilities
}

/** `<transport>/configure`, the page the addon itself publishes. */
export function addonConfigureUrl(addon: InstalledAddon): string {
  return installedManifest(addon)?.configureUrl ?? `${addon.transportUrl}/configure`
}

/** The manifest at an install link, checked before it enters the installed set. */
export function parseInstallManifest(base: string, manifestJson: string): AddonManifest {
  let manifest: AddonManifest
  try {
    manifest = parseManifest(base, manifestJson)
  } catch (error) {
    throw new AddonError("That link isn't a Stremio addon manifest.", { cause: error })
  }
  if (manifest.resources.length === 0) {
    throw new AddonError("That addon doesn't offer catalogs, details, sources or subtitles.")
  }
  return manifest
}

export type AddonInstallOptions = {
  /** Install time to record; injectable for tests. */
  now?: () => number
  timeoutMs?: number
  signal?: AbortSignal
}

/**
 * Fetches the manifest, checks it is a manifest, and returns the entry the store appends. The
 * store owns deduplication and persistence; this is the install request itself.
 */
export async function installAddon(
  transport: HttpTransport,
  rawUrl: string,
  options: AddonInstallOptions = {},
): Promise<InstalledAddon> {
  const base = normalizeAddonUrl(rawUrl)
  if (base === null) {
    throw new AddonError(
      "Paste the addon's install link, starting with https://, like https://addon.example/manifest.json.",
    )
  }
  let manifestJson: string
  try {
    manifestJson = responseBody(
      await transport.execute(
        {
          url: `${base}/manifest.json`,
          method: 'GET',
          timeoutMs: options.timeoutMs ?? ADDON_INSTALL_TIMEOUT_MS,
        },
        options.signal,
      ),
    )
  } catch (error) {
    throw new AddonError("Couldn't reach that addon. Check the link and your connection.", { cause: error })
  }
  const manifest = parseInstallManifest(base, manifestJson)
  return {
    transportUrl: base,
    manifestJson,
    enabled: true,
    addedAt: (options.now ?? Date.now)(),
    resources: manifest.resources.map((resource) => resource.name),
  }
}
