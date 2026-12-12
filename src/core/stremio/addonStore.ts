import type { AddonManifest } from '../models/stremio'
import type { StremioAccount, StremioAccountClient } from './account'
import { addonDescriptors, installAddon, installedManifest, normalizeAddonUrl } from './addonInstall'
import type { InstalledAddon } from './addonInstall'
import { mergeAddonLists } from './addonMirror'
import { defaultAddons } from './defaultAddons'
import type { HttpTransport } from './httpTransport'
import { isObject } from './json'

interface AddonPersistence {
  get(key: string): string | null
  set(key: string, value: string): void
}

interface AddonSnapshot {
  addons: InstalledAddon[]
  manifests: AddonManifest[]
}

interface AddonState {
  addons: InstalledAddon[]
  removed: string[]
  uploaded: string[]
  orderPending?: boolean
  accountId?: string
}

const storageKey = 'addons'

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function storedAddons(raw: string | null): AddonState {
  const empty = { addons: [], removed: [], uploaded: [] }
  if (raw !== null) {
    try {
      const state: unknown = JSON.parse(raw)
      if (isObject(state) && Array.isArray(state.addons)) {
        return {
          addons: state.addons.flatMap((addon: unknown): InstalledAddon[] => {
            if (!isObject(addon) || typeof addon.transportUrl !== 'string' || typeof addon.manifestJson !== 'string') return []
            const base = normalizeAddonUrl(addon.transportUrl)
            if (!base) return []
            return [{
              transportUrl: base, manifestJson: addon.manifestJson, enabled: addon.enabled !== false,
              addedAt: typeof addon.addedAt === 'number' ? addon.addedAt : 0, resources: strings(addon.resources),
            }]
          }),
          removed: strings(state.removed),
          orderPending: state.orderPending === true,
          uploaded: strings(state.uploaded),
          accountId: typeof state.accountId === 'string' ? state.accountId : undefined,
        }
      }
    } catch { /* Older and damaged entries are seeded again. */ }
  }
  return {
    ...empty,
    addons: defaultAddons.map(({ baseUrl, manifest }) => ({
      transportUrl: baseUrl, manifestJson: JSON.stringify(manifest), enabled: true, addedAt: 0,
      resources: manifest.resources.map((resource) => typeof resource === 'string' ? resource : resource.name),
    })),
  }
}

function snapshot(addons: InstalledAddon[]): AddonSnapshot {
  return {
    addons,
    manifests: addons.flatMap((addon) => {
      const manifest = addon.enabled ? installedManifest(addon) : null
      return manifest ? [manifest] : []
    }),
  }
}

export class AddonStore {
  private state: AddonState
  private snapshot: AddonSnapshot
  private pending = Promise.resolve()
  private readonly subscribers = new Set<() => void>()

  constructor(private readonly http: HttpTransport, private readonly persistence: AddonPersistence) {
    this.state = storedAddons(persistence.get(storageKey))
    this.snapshot = snapshot(this.state.addons)
  }

  readonly getSnapshot = (): AddonSnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.subscribers.add(listener)
    return () => { this.subscribers.delete(listener) }
  }

  async install(url: string, signal?: AbortSignal): Promise<InstalledAddon> {
    const addon = await installAddon(this.http, url, { signal })
    signal?.throwIfAborted()
    const key = addon.transportUrl.toLowerCase()
    const exists = this.state.addons.some((entry) => entry.transportUrl.toLowerCase() === key)
    const addons = exists
      ? this.state.addons.map((entry) => entry.transportUrl.toLowerCase() === key ? addon : entry)
      : [...this.state.addons, addon]
    this.save({ ...this.state, addons, removed: this.state.removed.filter((entry) => entry !== key) })
    return addon
  }

  remove(url: string): void {
    this.save({
      ...this.state,
      addons: this.state.addons.filter((addon) => addon.transportUrl !== url),
      removed: [...new Set([...this.state.removed, url.toLowerCase()])],
    })
  }

  setEnabled(url: string, enabled: boolean): void {
    this.save({ ...this.state, addons: this.state.addons.map((addon) => addon.transportUrl === url ? { ...addon, enabled } : addon) })
  }

  /**
   * Moves an addon one place up or down. Sources and Discover rails are listed in this order,
   * so the order is kept with the installed set rather than in the view that sets it.
   */
  move(url: string, up: boolean): void {
    const index = this.state.addons.findIndex((addon) => addon.transportUrl === url)
    if (index < 0) return
    const target = up ? index - 1 : index + 1
    if (target < 0 || target >= this.state.addons.length) return
    const addons = [...this.state.addons]
    const moved = addons[index]
    const displaced = addons[target]
    if (moved === undefined || displaced === undefined) return
    addons[index] = displaced
    addons[target] = moved
    this.save({ ...this.state, addons, orderPending: true })
  }

  mirror(
    account: StremioAccount,
    client: Pick<StremioAccountClient, 'addons' | 'setAddons'>,
    signal?: AbortSignal,
  ): Promise<void> {
    const work = this.pending.then(async () => {
      signal?.throwIfAborted()
      const remote = await client.addons(account, signal)
      signal?.throwIfAborted()
      const accountId = account.userId || account.email
      const sameAccount = this.state.accountId === undefined || this.state.accountId === accountId
      const removed = sameAccount ? this.state.removed : []
      const uploaded = sameAccount ? this.state.uploaded : []
      const merged = mergeAddonLists(this.state.addons, remote, removed, uploaded, Date.now())
      // A pull normally follows Stremio's order. Keep explicit local moves until
      // acknowledged, while still applying remote removals and appending new entries.
      const orderPending = sameAccount && this.state.orderPending
      if (orderPending) {
        const rank = new Map(this.state.addons.map((addon, index) => [addon.transportUrl, index]))
        const last = rank.size
        merged.addons.sort((a, b) => (rank.get(a.transportUrl) ?? last) - (rank.get(b.transportUrl) ?? last))
      }
      const descriptors = addonDescriptors(merged.addons)
      const local = new Set(merged.addons.map(({ transportUrl }) => transportUrl.toLowerCase()))
      this.save({ addons: merged.addons, accountId, removed, orderPending, uploaded: [...merged.onAccount] })
      if (orderPending || [...local].some((url) => !merged.onAccount.has(url)) || removed.some((url) => remote.some((entry) =>
        typeof entry.transportUrl === 'string' && normalizeAddonUrl(entry.transportUrl)?.toLowerCase() === url))) {
        await client.setAddons(account, descriptors, signal)
        signal?.throwIfAborted()
        // A second move during upload still needs its own sync.
        this.save({ ...this.state, uploaded: [...local],
          orderPending: this.state.addons !== merged.addons && this.state.orderPending })
      }
    })
    this.pending = work.catch(() => undefined)
    return work
  }

  private save(state: AddonState): void {
    const changed = state.addons !== this.state.addons
    this.persistence.set(storageKey, JSON.stringify(state))
    this.state = state
    if (changed) {
      this.snapshot = snapshot(state.addons)
      for (const listener of this.subscribers) listener()
    }
  }
}
