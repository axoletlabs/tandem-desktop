import { describe, expect, it } from 'vitest'

import { mergeAddonLists } from './addonMirror'
import type { AddonDescriptor, InstalledAddon, RemoteAddon } from './addonInstall'
import type { JsonObject } from './json'

/**
 * Mirrors the account's addon set. Removing an addon in any Stremio app must remove it here,
 * while an addon installed here but not yet uploaded must survive the pull that precedes the push.
 */
describe('addonMirror', () => {
  function manifest(name: string): string {
    return `
      {
        "id": "org.example.${name}",
        "name": "${name}",
        "version": "1.0.0",
        "types": ["movie"],
        "resources": ["catalog"],
        "catalogs": [{"type": "movie", "id": "top", "name": "Top"}]
      }
    `
  }

  function descriptor(url: string, name: string): AddonDescriptor {
    return {
      transportUrl: `${url}/manifest.json`,
      transportName: 'http',
      manifest: JSON.parse(manifest(name)) as JsonObject,
    }
  }

  function local(url: string, name: string): InstalledAddon {
    return {
      transportUrl: url,
      manifestJson: manifest(name),
      enabled: true,
      addedAt: 0,
      resources: ['catalog'],
    }
  }

  it('anAddonRemovedInTheAccountIsRemovedHere', () => {
    const current = [local('https://films.example', 'Films'), local('https://subtitles.example', 'Subs')]
    const remote = [descriptor('https://films.example', 'Films')]
    const result = mergeAddonLists(
      current,
      remote,
      new Set(),
      new Set(['https://films.example', 'https://subtitles.example']),
      0,
    )
    expect(result.addons.map((addon) => addon.transportUrl)).toEqual(['https://films.example'])
    expect(result.removed).toBe(1)
    expect(result.added).toBe(0)
  })

  it('aFreshLocalAddonSurvivesUntilItIsUploaded', () => {
    const current = [local('https://films.example', 'Films'), local('https://new.example', 'New')]
    const remote = [descriptor('https://films.example', 'Films')]
    const result = mergeAddonLists(current, remote, new Set(), new Set(['https://films.example']), 0)
    expect(result.addons.map((addon) => addon.transportUrl)).toEqual([
      'https://films.example',
      'https://new.example',
    ])
    expect(result.removed).toBe(0)
  })

  it('theAccountOrderWinsAndNewAddonsAreAdded', () => {
    const current = [local('https://a.example', 'A'), local('https://b.example', 'B')]
    const remote = [
      descriptor('https://b.example', 'B'),
      descriptor('https://c.example', 'C'),
      descriptor('https://a.example', 'A'),
    ]
    const result = mergeAddonLists(
      current,
      remote,
      new Set(),
      new Set(['https://a.example', 'https://b.example']),
      0,
    )
    expect(result.addons.map((addon) => addon.transportUrl)).toEqual([
      'https://b.example',
      'https://c.example',
      'https://a.example',
    ])
    expect(result.added).toBe(1)
    expect(result.onAccount).toEqual(
      new Set(['https://b.example', 'https://c.example', 'https://a.example']),
    )
  })

  it('anAddonRemovedHereIsNotTakenBackFromTheAccount', () => {
    const current: InstalledAddon[] = []
    const remote = [descriptor('https://films.example', 'Films')]
    const result = mergeAddonLists(current, remote, new Set(['https://films.example']), new Set(), 0)
    expect(result.addons).toEqual([])
    expect(result.added).toBe(0)
  })

  it('anUnreadableRemoteManifestDoesNotEnterTheSet', () => {
    const broken: RemoteAddon = {
      transportUrl: 'https://broken.example/manifest.json',
      manifest: { id: 'broken' },
    }
    const result = mergeAddonLists([], [broken], new Set(), new Set(), 0)
    expect(result.addons).toEqual([])
    expect(result.added).toBe(0)
  })
})
