import { describe, expect, test } from 'vitest'
import { buildOfflineHtml, buildServiceWorker, buildWebManifest, normalizeWebBase } from '../../../viteWebPwa'
import { canApplyUpdate, formatBytes } from './usePwa'

describe('PWA manifest, service worker and update policy', () => {
  test('normalizes base URLs and builds a valid standalone manifest', () => {
    expect(normalizeWebBase('web')).toBe('/web/')
    expect(normalizeWebBase('/web/')).toBe('/web/')
    expect(normalizeWebBase('/')).toBe('/')

    const manifest = buildWebManifest('/web/')
    expect(manifest).toMatchObject({
      id: '/web/',
      name: 'Tandem',
      short_name: 'Tandem',
      start_url: '/web/',
      scope: '/web/',
      display: 'standalone',
      background_color: '#0B0B0C',
      theme_color: '#0B0B0C',
    })
    expect(manifest.icons.map((icon) => icon.sizes)).toEqual(['192x192', '512x512', '512x512'])
    expect(manifest.icons.some((icon) => icon.purpose === 'maskable')).toBe(true)
  })

  test('offline fallback page links back to the app scope and uses Tandem Night palette', () => {
    const html = buildOfflineHtml('/web/')
    expect(html).toContain('#0b0b0c')
    expect(html).toContain('href="/web/"')
    expect(html).toContain('You are offline')
  })

  test('service worker defers activation until SKIP_WAITING and bypasses media, range and cross-origin traffic', () => {
    const sw = buildServiceWorker({
      buildId: 'abc123def456',
      base: '/web/',
      precacheUrls: ['/web/', '/web/index.html', '/web/offline.html', '/web/assets/index-1.js'],
    })
    expect(sw).toContain("const BUILD_ID = \"abc123def456\"")
    expect(sw).toContain("event.data.type === 'SKIP_WAITING'")
    expect(sw).toContain("request.headers.has('range')")
    expect(sw).toContain('url.origin !== self.location.origin')
    expect(sw).toContain("key.startsWith('tandem-shell-')")
    expect(sw).not.toContain('tandem-catalog-v1')
  })

  test('defers reload while playback or a live room is busy and formats storage bytes cleanly', () => {
    expect(canApplyUpdate(true, false)).toBe(true)
    expect(canApplyUpdate(true, true)).toBe(false)
    expect(canApplyUpdate(false, false)).toBe(false)
    expect(formatBytes(0)).toBe('0 KB')
    expect(formatBytes(512 * 1024)).toBe('512 KB')
    expect(formatBytes(14.5 * 1024 * 1024)).toBe('14.5 MB')
  })
})
