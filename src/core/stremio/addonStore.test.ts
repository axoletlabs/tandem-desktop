import { describe, expect, it } from 'vitest'

import { addonDescriptors } from './addonInstall'
import { AddonStore } from './addonStore'
import type { InstalledAddon } from './addonInstall'
import type { HttpTransport } from './httpTransport'

/**
 * The installed addon set, minus the network. Ordering matters beyond taste: sources and
 * Discover rails follow the stored order, so a move has to reach storage, not just the view.
 */
function addon(host: string, name: string, enabled = true): InstalledAddon {
  return {
    transportUrl: `https://${host}`,
    manifestJson: JSON.stringify({
      id: `org.example.${name.toLowerCase()}`,
      name,
      version: '1.0.0',
      types: ['movie'],
      resources: ['catalog'],
      catalogs: [{ type: 'movie', id: 'top', name: 'Top' }],
    }),
    enabled,
    addedAt: 0,
    resources: ['catalog'],
  }
}

const FILMS = addon('films.example', 'Films')
const SUBS = addon('subs.example', 'Subs')
const TRAILERS = addon('trailers.example', 'Trailers')

const http: HttpTransport = {
  execute: () => Promise.reject(new Error('The addon store makes no requests in these tests.')),
}

function storage(seed?: readonly InstalledAddon[]) {
  const values = new Map<string, string>()
  if (seed !== undefined) {
    values.set('addons', JSON.stringify({ addons: seed, removed: [], uploaded: [] }))
  }
  return {
    values,
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => { values.set(key, value) },
  }
}

function urls(store: AddonStore): string[] {
  return store.getSnapshot().addons.map((entry) => entry.transportUrl)
}

function persistedUrls(values: Map<string, string>): string[] {
  const raw = values.get('addons')
  if (raw === undefined) return []
  const state = JSON.parse(raw) as { addons: { transportUrl: string }[] }
  return state.addons.map((entry) => entry.transportUrl)
}

describe('AddonStore', () => {
  it('retries a local reorder after a failed sync without dropping new remote addons', async () => {
    const persistence = storage([FILMS, SUBS])
    const store = new AddonStore(http, persistence)
    const account = { userId: 'test', email: '', fullname: '', authKey: '', signedInAt: 0 }
    const addons = () => Promise.resolve(addonDescriptors([FILMS, SUBS, TRAILERS]))
    store.move(SUBS.transportUrl, true)
    await expect(store.mirror(account, { addons, setAddons: () => Promise.reject(new Error('offline')) }))
      .rejects.toThrow('offline')
    const retry = new AddonStore(http, persistence)
    await retry.mirror(account, { addons, setAddons: (_, entries) => {
      expect(entries).toEqual(addonDescriptors([SUBS, FILMS, TRAILERS]))
      return Promise.resolve()
    } })
    expect(urls(retry)).toEqual([SUBS.transportUrl, FILMS.transportUrl, TRAILERS.transportUrl])
    await retry.mirror(account, { addons, setAddons: () => Promise.reject(new Error('unexpected upload')) })
    expect(urls(retry)).toEqual([FILMS.transportUrl, SUBS.transportUrl, TRAILERS.transportUrl])
  })

  it('moves an addon up and persists the new order', () => {
    const persistence = storage([FILMS, SUBS, TRAILERS])
    const store = new AddonStore(http, persistence)

    store.move(SUBS.transportUrl, true)

    expect(urls(store)).toEqual([SUBS.transportUrl, FILMS.transportUrl, TRAILERS.transportUrl])
    expect(persistedUrls(persistence.values)).toEqual(urls(store))
  })

  it('moves an addon down and tells subscribers', () => {
    const store = new AddonStore(http, storage([FILMS, SUBS, TRAILERS]))
    let notified = 0
    const unsubscribe = store.subscribe(() => { notified += 1 })

    store.move(FILMS.transportUrl, false)

    expect(urls(store)).toEqual([SUBS.transportUrl, FILMS.transportUrl, TRAILERS.transportUrl])
    expect(notified).toBe(1)
    unsubscribe()
  })

  it('does nothing at the ends of the list', () => {
    const persistence = storage([FILMS, SUBS])
    const store = new AddonStore(http, persistence)
    let notified = 0
    store.subscribe(() => { notified += 1 })

    store.move(FILMS.transportUrl, true)
    store.move(SUBS.transportUrl, false)

    expect(urls(store)).toEqual([FILMS.transportUrl, SUBS.transportUrl])
    expect(notified).toBe(0)
    expect(persistedUrls(persistence.values)).toEqual([FILMS.transportUrl, SUBS.transportUrl])
  })

  it('ignores a move for an addon that is not installed', () => {
    const store = new AddonStore(http, storage([FILMS, SUBS]))

    store.move('https://missing.example', true)

    expect(urls(store)).toEqual([FILMS.transportUrl, SUBS.transportUrl])
  })

  it('reorders when one addon is disabled, and disabling survives a reload', () => {
    const persistence = storage([FILMS, SUBS, TRAILERS])
    const store = new AddonStore(http, persistence)

    store.setEnabled(SUBS.transportUrl, false)
    store.move(TRAILERS.transportUrl, true)

    expect(urls(store)).toEqual([FILMS.transportUrl, TRAILERS.transportUrl, SUBS.transportUrl])
    expect(store.getSnapshot().manifests).toHaveLength(2)
    expect(store.getSnapshot().addons.find((entry) => entry.transportUrl === SUBS.transportUrl)?.enabled).toBe(false)

    const reloaded = new AddonStore(http, persistence)
    expect(reloaded.getSnapshot().addons.map((entry) => entry.enabled)).toEqual([true, true, false])
  })

  it('removes an addon, remembers it and keeps the remaining order', () => {
    const persistence = storage([FILMS, SUBS, TRAILERS])
    const store = new AddonStore(http, persistence)

    store.remove(SUBS.transportUrl)

    expect(urls(store)).toEqual([FILMS.transportUrl, TRAILERS.transportUrl])
    expect(persistedUrls(persistence.values)).toEqual(urls(store))
    const raw = persistence.values.get('addons')
    expect(raw).toBeDefined()
    expect(JSON.parse(raw ?? '{}')).toMatchObject({ removed: [SUBS.transportUrl.toLowerCase()] })
  })

  it('keeps the moved order across a fresh store from the same storage', () => {
    const persistence = storage([FILMS, SUBS, TRAILERS])
    const store = new AddonStore(http, persistence)
    store.move(TRAILERS.transportUrl, true)
    store.move(TRAILERS.transportUrl, true)

    const reloaded = new AddonStore(http, persistence)

    expect(urls(reloaded)).toEqual([TRAILERS.transportUrl, FILMS.transportUrl, SUBS.transportUrl])
  })
})
