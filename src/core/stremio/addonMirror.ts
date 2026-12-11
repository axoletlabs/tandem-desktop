import { parseManifest } from './addonProtocol'
import { normalizeAddonUrl, type InstalledAddon, type RemoteAddon } from './addonInstall'
import { isObject } from './json'

/** The outcome of one pull: the new local set, what changed, and what the account holds. */
export type AddonMergeResult = {
  addons: InstalledAddon[]
  added: number
  removed: number
  onAccount: Set<string>
}

/**
 * Mirrors the account's addon set. Removing an addon in any Stremio app removes it here, while
 * an addon installed here but not yet uploaded survives the pull that precedes the push.
 *
 * Order is meaningful: it decides which source is offered first, so the account's order wins.
 * A local addon the account has never seen is kept for the caller to upload; one that was
 * uploaded before and is gone now was deleted on another device, so it is removed here too.
 *
 * This is the pure half of the store's pull: it touches no storage and performs no requests.
 */
export function mergeAddonLists(
  current: readonly InstalledAddon[],
  remote: readonly RemoteAddon[],
  gone: Iterable<string>,
  uploaded: Iterable<string>,
  now: number,
): AddonMergeResult {
  const byUrl = new Map(current.map((addon) => [addon.transportUrl.toLowerCase(), addon]))
  const goneSet = lowerSet(gone)
  const uploadedSet = lowerSet(uploaded)
  const ordered: InstalledAddon[] = []
  const seen = new Set<string>()
  let added = 0
  for (const descriptor of remote) {
    const raw = typeof descriptor.transportUrl === 'string' ? descriptor.transportUrl : null
    if (raw === null) continue
    const base = normalizeAddonUrl(raw)
    if (base === null) continue
    const key = base.toLowerCase()
    if (goneSet.has(key) || seen.has(key)) continue
    seen.add(key)
    const existing = byUrl.get(key)
    if (existing !== undefined) {
      ordered.push(existing)
      continue
    }
    const manifest = descriptor['manifest']
    if (!isObject(manifest)) continue
    const body = JSON.stringify(manifest)
    let resources: string[]
    try {
      resources = parseManifest(base, body).resources.map((resource) => resource.name)
    } catch {
      continue
    }
    if (resources.length === 0) continue
    ordered.push({
      transportUrl: base,
      manifestJson: body,
      enabled: true,
      addedAt: now,
      resources,
    })
    added++
  }
  let removed = 0
  for (const addon of current) {
    const key = addon.transportUrl.toLowerCase()
    if (seen.has(key)) continue
    if (uploadedSet.has(key)) {
      removed++
    } else {
      // A fresh install that has not reached the account yet.
      ordered.push(addon)
    }
  }
  return { addons: ordered, added, removed, onAccount: new Set(seen) }
}

function lowerSet(values: Iterable<string>): Set<string> {
  const out = new Set<string>()
  for (const value of values) out.add(value.toLowerCase())
  return out
}
