import { describe, expect, it } from 'vitest'

import {
  AddonError,
  addonCapabilities,
  addonConfigureUrl,
  addonDescriptors,
  isCoreAddon,
  normalizeAddonUrl,
  parseAddonHub,
  type InstalledAddon,
} from './addonInstall'

const manifest = `
  {
    "id": "org.example.addon",
    "name": "Example",
    "version": "1.2.3",
    "description": "Catalogs and subtitles.",
    "types": ["movie", "series"],
    "resources": ["catalog", "meta", "subtitles"],
    "catalogs": [{"type": "movie", "id": "top", "name": "Top"}]
  }
`

describe('addonInstall', () => {
  it('acceptsTheUrlShapesPeoplePaste', () => {
    // What addon sites hand out, and what the Stremio "install" button copies.
    const expected = 'https://addon.example'
    expect(normalizeAddonUrl('https://addon.example/manifest.json')).toBe(expected)
    expect(normalizeAddonUrl('https://addon.example/configure')).toBe(expected)
    expect(normalizeAddonUrl('https://addon.example/?key=abc#top')).toBe(expected)
    expect(normalizeAddonUrl('stremio://addon.example/manifest.json')).toBe(expected)
    expect(normalizeAddonUrl('  https://addon.example/  ')).toBe(expected)
    // A host copied from an addon page is a link too.
    expect(normalizeAddonUrl('addon.example')).toBe(expected)
    expect(normalizeAddonUrl('addon.example/manifest.json')).toBe(expected)
  })

  it('rejectsLinksThatCannotBeAnAddon', () => {
    expect(normalizeAddonUrl('')).toBeNull()
    expect(normalizeAddonUrl('not a link')).toBeNull()
    expect(normalizeAddonUrl('ftp://addon.example')).toBeNull()
    expect(normalizeAddonUrl('https://')).toBeNull()
  })

  it('knowsWhichAddonsTheAppCannotDoWithout', () => {
    expect(isCoreAddon('https://v3-cinemeta.strem.io')).toBe(true)
    expect(isCoreAddon('https://torrentio.strem.fun')).toBe(true)
    expect(isCoreAddon('HTTPS://TORRENTIO.STREM.FUN')).toBe(true)
    expect(isCoreAddon('https://addon.example')).toBe(false)
    expect(isCoreAddon('https://v3-cinemeta.strem.io.example')).toBe(false)
  })

  it('communityListKeepsOnlyFilmAndSeriesAddons', () => {
    const body = `
      [
        {
          "transportUrl": "https://films.example/manifest.json",
          "transportName": "http",
          "manifest": {
            "id": "films", "name": "Films", "types": ["movie"],
            "resources": ["catalog"], "catalogs": [{"type": "movie", "id": "a", "name": "A"}]
          }
        },
        {
          "transportUrl": "https://anime-only.example/manifest.json",
          "transportName": "http",
          "manifest": {
            "id": "anime", "name": "Anime", "types": ["anime"],
            "resources": ["catalog"], "catalogs": [{"type": "anime", "id": "b", "name": "B"}]
          }
        },
        {
          "transportUrl": "https://films.example/manifest.json",
          "transportName": "http",
          "manifest": {
            "id": "films", "name": "Films", "types": ["movie"],
            "resources": ["catalog"], "catalogs": [{"type": "movie", "id": "a", "name": "A"}]
          }
        }
      ]
    `
    const entries = parseAddonHub(body, new Set(['https://films.example']))
    expect(entries).toHaveLength(1)
    expect(entries[0]?.transportUrl).toBe('https://films.example')
    expect(entries[0]?.installed).toBe(true)
  })

  it('communityListSurfacesAReadableError', () => {
    let caught: unknown
    try {
      parseAddonHub('<html>not json</html>', new Set())
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(AddonError)
    expect((caught as Error).message.trim()).not.toBe('')
  })

  it('descriptorIsTheShapeStremioExpects', () => {
    const addon: InstalledAddon = {
      transportUrl: 'https://addon.example',
      manifestJson: manifest,
      enabled: true,
      addedAt: 0,
      resources: ['catalog', 'meta', 'subtitles'],
    }
    const descriptor = addonDescriptors([addon])[0]
    expect(descriptor?.transportUrl).toBe('https://addon.example/manifest.json')
    expect(descriptor?.transportName).toBe('http')
    const carried = descriptor?.manifest
    // The served manifest is passed through, including fields this app does not model.
    expect(carried['version']).toBe('1.2.3')
    expect(carried['resources']).toHaveLength(3)
    expect(addonCapabilities(addon).join(' · ')).toBe('Catalogs · Details · Subtitles')
    expect(addonConfigureUrl(addon)).toBe('https://addon.example/configure')
  })
})
