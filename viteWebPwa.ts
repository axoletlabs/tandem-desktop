import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

export interface WebManifestIcon {
  src: string
  sizes: string
  type: string
  purpose: string
}

export interface WebManifest {
  id: string
  name: string
  short_name: string
  description: string
  start_url: string
  scope: string
  display: 'standalone'
  background_color: string
  theme_color: string
  icons: WebManifestIcon[]
}

export function normalizeWebBase(raw: string): string {
  const withLead = raw.startsWith('/') ? raw : `/${raw}`
  return withLead.endsWith('/') ? withLead : `${withLead}/`
}

/** The unicode-range Google Fonts, Fontsource and others publish for "latin". */
export const latinRange = 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD'

const latinWeights: ReadonlyArray<{ file: string; weight: number }> = [
  { file: 'inter_regular', weight: 400 },
  { file: 'inter_medium', weight: 500 },
  { file: 'inter_semibold', weight: 600 },
  { file: 'inter_bold', weight: 700 },
]

export interface LatinFontAsset {
  fileName: string
  source: Buffer
  weight: number
}

/**
 * The Latin Inter subsets (see scripts/subset-inter.py), about 31 kB each against 116 kB for the
 * full files. The web build loads these first and falls back to the full faces by unicode-range.
 */
export function latinInterAssets(root = process.cwd()): LatinFontAsset[] {
  return latinWeights.map(({ file, weight }) => {
    const source = readFileSync(path.resolve(root, 'src/ui/assets/fonts-latin', `${file}.latin.woff2`))
    const hash = createHash('sha256').update(source).digest('hex').slice(0, 8)
    return { fileName: `assets/${file}.latin-${hash}.woff2`, source, weight }
  })
}

/** One stylesheet with the Latin faces; it is linked after the main stylesheet so it wins for its range. */
export function latinInterStylesheet(root = process.cwd()): { fileName: string; source: string } {
  const faces = latinInterAssets(root).map((asset) =>
    `@font-face{font-family:Inter;font-style:normal;font-weight:${asset.weight};font-display:swap;`
    + `src:url(${path.basename(asset.fileName)}) format("woff2");unicode-range:${latinRange}}`)
  const source = `/* Inter Latin subsets; the full Inter faces in the main stylesheet cover every other script. */\n${faces.join('\n')}\n`
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 8)
  return { fileName: `assets/inter-latin-${hash}.css`, source }
}

export function buildWebManifest(rawBase: string): WebManifest {
  const base = normalizeWebBase(rawBase)
  return {
    id: base,
    name: 'Tandem',
    short_name: 'Tandem',
    description: 'Watch movies and shows together.',
    start_url: base,
    scope: base,
    display: 'standalone',
    background_color: '#0B0B0C',
    theme_color: '#0B0B0C',
    icons: [
      { src: `${base}icons/icon-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `${base}icons/icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: `${base}icons/icon-maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
}

export function buildOfflineHtml(rawBase: string): string {
  const base = normalizeWebBase(rawBase)
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="theme-color" content="#0B0B0C" />
    <title>Tandem — Offline</title>
    <style>
      :root { color-scheme: dark; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100dvh;
        display: grid;
        place-items: center;
        padding: calc(24px + env(safe-area-inset-top, 0px)) 20px calc(24px + env(safe-area-inset-bottom, 0px));
        background: #0b0b0c;
        color: #e6e6ea;
        font: 17px/1.4 -apple-system, BlinkMacSystemFont, Inter, system-ui, sans-serif;
      }
      main {
        width: min(420px, 100%);
        padding: 28px 24px;
        border-radius: 20px;
        background: #1c1c1e;
        border: 1px solid rgb(255 255 255 / 8%);
        text-align: center;
      }
      img { display: block; width: 56px; height: 56px; margin: 0 auto 16px; border-radius: 14px; }
      h1 { margin: 0 0 8px; font-size: 22px; line-height: 1.25; font-weight: 700; }
      p { margin: 0 0 20px; color: #98989f; font-size: 15px; line-height: 1.45; }
      a {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: 48px;
        padding: 0 24px;
        border-radius: 14px;
        background: #409cff;
        color: #0b0b0c;
        font-size: 16px;
        font-weight: 600;
        text-decoration: none;
      }
    </style>
  </head>
  <body>
    <main>
      <img src="${base}icons/icon-192.png" alt="" width="56" height="56" />
      <h1>You are offline</h1>
      <p>Connect to the internet to browse catalogs or join a watch room.</p>
      <a href="${base}">Try again</a>
    </main>
  </body>
</html>
`
}

export function buildServiceWorker(options: {
  buildId: string
  base: string
  precacheUrls: readonly string[]
}): string {
  const base = normalizeWebBase(options.base)
  const urls = Array.from(new Set(options.precacheUrls))
  return `/* Tandem web app shell service worker (${options.buildId}) */
const BUILD_ID = ${JSON.stringify(options.buildId)};
const CACHE_NAME = 'tandem-shell-' + BUILD_ID;
const SCOPE_PATH = ${JSON.stringify(base)};
const INDEX_URL = ${JSON.stringify(`${base}index.html`)};
const OFFLINE_URL = ${JSON.stringify(`${base}offline.html`)};
const PRECACHE_URLS = ${JSON.stringify(urls, null, 2)};
const SHELL_SET = new Set(PRECACHE_URLS);
const MEDIA_EXT = /\\.(?:mp4|m3u8|ts|m4s|mkv|webm|vtt|srt|mpd|m4a|mp3)$/i;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith('tandem-shell-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  if (request.headers.has('range')) return;
  if (request.destination === 'video' || request.destination === 'audio') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(SCOPE_PATH)) return;
  if (url.pathname === SCOPE_PATH + 'sw.js') return;
  if (MEDIA_EXT.test(url.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(INDEX_URL, copy)));
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          return (await cache.match(INDEX_URL)) || (await cache.match(OFFLINE_URL)) || Response.error();
        })
    );
    return;
  }

  if (url.pathname.includes('/assets/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)));
          }
          return response;
        });
      })
    );
    return;
  }

  if (!SHELL_SET.has(url.pathname)) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)));
          }
          return response;
        })
        .catch(() => cached || Response.error());
      return cached || network;
    })
  );
});
`
}

/**
 * The origin to add to the policy for the engine API ("Use my computer" away from home). In
 * production it is the site's own origin, which the policy already covers. A build that points
 * it elsewhere through VITE_ENGINE_URL, as the browser suite does at a loopback relay, needs
 * it named: plain http is covered by nothing else.
 */
function extraEngineOrigin(): string {
  if (!process.env.VITE_ENGINE_URL) return ''
  try {
    const { origin, protocol } = new URL(process.env.VITE_ENGINE_URL)
    return protocol === 'http:' ? ` ${origin}` : ''
  } catch {
    return ''
  }
}

export function viteWebPwa(rawBase: string, options: { root?: string } = {}): Plugin {
  const base = normalizeWebBase(rawBase)
  const root = options.root ?? process.cwd()
  const engine = extraEngineOrigin()
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: data: blob:",
    `media-src 'self' https: blob:${engine}`,
    `connect-src 'self' https: wss:${engine}`,
    "font-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ')

  return {
    name: 'tandem-web-pwa',
    apply: 'build',
    transformIndexHtml(html) {
      const viewportTag = '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />'
      // The policy meta goes in before any script or stylesheet tag so it covers every resource.
      // Inter is display-swapped: its preloads yield bandwidth to the entry script on slow links
      // without holding first paint, and still arrive with the shell on fast ones. Font hrefs are
      // Vite asset placeholders at this point, so the full-font preloads are replaced wholesale.
      const latin = latinInterAssets(root)
      const preload = [latin[0], latin[2]].filter((asset): asset is LatinFontAsset => asset !== undefined)
        .map((asset) => `<link rel="preload" href="${base}${asset.fileName}" as="font" type="font/woff2" crossorigin fetchpriority="low" />`)
        .join('\n    ')
      const policyFirst = html
        .replace(/(?:<link rel="preload" href="[^"]+" as="font" type="font\/woff2" crossorigin \/>\s*)+/, `${preload}\n    `)
        .replace(
          /<meta name="viewport" content="[^"]*"\s*\/?>/,
          `${viewportTag}\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`,
        )
      if (policyFirst === html || !policyFirst.includes('Content-Security-Policy')) {
        throw new Error('index.html has no viewport meta tag to anchor the web build meta tags to')
      }
      // The Latin faces come after the main stylesheet so they win for their range; a title in
      // another script still resolves to the full Inter faces declared there.
      const faces = latinInterStylesheet(root)
      return policyFirst.replace(
        '</head>',
        [
          '    <meta name="apple-mobile-web-app-capable" content="yes" />',
          '    <meta name="mobile-web-app-capable" content="yes" />',
          '    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />',
          '    <meta name="apple-mobile-web-app-title" content="Tandem" />',
          `    <link rel="apple-touch-icon" sizes="180x180" href="${base}icons/apple-touch-icon.png" />`,
          `    <link rel="manifest" href="${base}manifest.webmanifest" />`,
          `    <link rel="stylesheet" href="${base}${faces.fileName}" />`,
          '  </head>',
        ].join('\n'),
      )
    },
    generateBundle(_options, bundle) {
      const manifest = buildWebManifest(base)
      const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`
      const offlineHtml = buildOfflineHtml(base)

      const latin = latinInterAssets(root)
      const faces = latinInterStylesheet(root)
      for (const asset of latin) this.emitFile({ type: 'asset', fileName: asset.fileName, source: asset.source })
      this.emitFile({ type: 'asset', fileName: faces.fileName, source: faces.source })
      const extra = new Map<string, Buffer>([...latin.map((asset) => [asset.fileName, asset.source] as const), [faces.fileName, Buffer.from(faces.source)] as const])

      const emittedFiles = [...Object.keys(bundle), ...extra.keys()].sort()
      const buildId = createHash('sha256')
      for (const fileName of emittedFiles) {
        const entry = bundle[fileName]
        buildId.update(fileName)
        if (entry?.type === 'chunk') buildId.update(entry.code)
        else if (entry?.type === 'asset') buildId.update(entry.source)
        else buildId.update(extra.get(fileName) ?? '')
      }
      // Precache every JS and CSS chunk plus the Latin Inter subsets (hls.js included) so a deploy
      // that replaces the service worker can never leave a running page without a chunk it needs.
      // The full Inter files are cached on first use only, when a title needs another script.
      const shellAssets = emittedFiles
        .filter((fileName) => fileName.startsWith('assets/')
          && (/\.(?:js|css)$/.test(fileName) || /\.latin-[a-f0-9]+\.woff2$/.test(fileName)))
        .map((fileName) => `${base}${fileName}`)

      const precacheUrls = [
        base,
        `${base}index.html`,
        `${base}offline.html`,
        `${base}manifest.webmanifest`,
        `${base}tandem.png`,
        `${base}icons/icon-192.png`,
        `${base}icons/icon-512.png`,
        `${base}icons/icon-maskable-512.png`,
        `${base}icons/apple-touch-icon.png`,
        ...shellAssets,
      ]

      // The worker template is part of the build id, so a service-worker-only fix still gets a
      // fresh cache name and the old cache is removed on activation.
      buildId.update(buildServiceWorker({ buildId: 'template', base, precacheUrls }))
      const swCode = buildServiceWorker({ buildId: buildId.digest('hex').slice(0, 12), base, precacheUrls })

      this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: manifestJson })
      this.emitFile({ type: 'asset', fileName: 'offline.html', source: offlineHtml })
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: swCode })
    },
  }
}
