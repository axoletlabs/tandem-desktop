import { movieUrl, serveMovie } from './videoFixture'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Page, type TestInfo } from '@playwright/test'

/**
 * Tandem desktop UI contract suite.
 *
 * Two kinds of coverage run side by side:
 * - deterministic fixtures installed with `page.route` for every state (loading, empty, error,
 *   interactions), so captures never depend on the network;
 * - a small live path against real Cinemeta for posters and detail metadata.
 *
 * The app's dev transport maps `/_addons/cinemeta` to https://v3-cinemeta.strem.io and
 * `/_addons/torrentio` to https://torrentio.strem.fun, so fixtures can answer the exact URLs
 * the app already requests.
 */

const SEARCH_LABEL = 'Search movies and series'
const ADDON_PATTERN = '**/_addons/**'
const ART_PATTERN = /\/__fixtures__\//
const APP_ORIGIN = new URL(process.env.TANDEM_URL ?? 'http://127.0.0.1:1420').origin

type CatalogMode = 'ok' | 'empty' | 'error'
type MetaMode = 'ok' | 'unavailable' | 'error'
type StreamMode = 'ok' | 'empty' | 'error' | 'direct' | 'broken' | 'hls' | 'headers'

type FixtureOptions = {
  catalogs?: CatalogMode
  search?: CatalogMode
  meta?: MetaMode
  streams?: StreamMode
  catalogGate?: Promise<void>
}

type FixtureItem = {
  id: string
  type: 'movie' | 'series'
  name: string
  poster: string
  background: string
  description: string
  releaseInfo: string
  imdbRating: string
  runtime: string
  genres: string[]
}

function svgMarkup(width: number, height: number, fill: string, label: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
    `viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="${fill}"/>` +
    `<text x="50%" y="50%" fill="#F5F0E6" font-family="Inter, sans-serif" font-size="30" ` +
    `text-anchor="middle" dominant-baseline="middle">${label}</text></svg>`
  )
}

/**
 * Artwork only renders an <img> for http(s) URLs and the live path needs real poster DOM, so
 * fixture posters are served from a local intercepted route rather than data URIs.
 */
function artUrl(fill: string, label: string, width: number, height: number): string {
  const params = new URLSearchParams({ fill, label, w: String(width), h: String(height) })
  return `${APP_ORIGIN}/__fixtures__/art.svg?${params.toString()}`
}

function item(
  id: string,
  type: FixtureItem['type'],
  name: string,
  fill: string,
  releaseInfo: string,
  imdbRating: string,
  runtime: string,
  genres: string[],
): FixtureItem {
  return {
    id,
    type,
    name,
    poster: artUrl(fill, name, 300, 450),
    background: artUrl(fill, name, 1280, 720),
    description: `${name} is a fixture title used by the screenshot suite.`,
    releaseInfo,
    imdbRating,
    runtime,
    genres,
  }
}

const MOVIES: FixtureItem[] = [
  item('tt1000001', 'movie', 'Fixture Movie One', '#31485f', '2024', '8.1', '121 min', ['Adventure', 'Drama']),
  item('tt1000002', 'movie', 'Fixture Movie Two', '#5f3131', '2023', '7.4', '104 min', ['Comedy']),
  item('tt1000003', 'movie', 'Fixture Movie Three', '#3f5f31', '2022', '6.9', '98 min', ['Thriller']),
  item('tt1000004', 'movie', 'Fixture Movie Four', '#4d3a5c', '2024', '7.8', '112 min', ['Sci-Fi']),
  item('tt1000005', 'movie', 'Fixture Movie Five', '#5c4b31', '2025', '8.0', '128 min', ['Drama']),
  item('tt1000006', 'movie', 'Fixture Movie Six', '#2f4e52', '2024', '7.2', '108 min', ['Crime']),
  item('tt1000007', 'movie', 'Fixture Movie Seven', '#573642', '2023', '7.6', '115 min', ['Mystery']),
  item('tt1000008', 'movie', 'Fixture Movie Eight', '#364a3f', '2022', '7.1', '101 min', ['Action']),
  item('tt1000009', 'movie', 'Fixture Movie Nine', '#484061', '2025', '8.3', '132 min', ['Drama']),
  item('tt1000010', 'movie', 'Fixture Movie Ten', '#594132', '2024', '7.5', '110 min', ['Thriller']),
  item('tt1000011', 'movie', 'Fixture Movie Eleven', '#2d4557', '2023', '7.0', '96 min', ['Comedy']),
  item('tt1000012', 'movie', 'Fixture Movie Twelve', '#4c3846', '2025', '7.9', '119 min', ['Adventure']),
  item('tt1000013', 'movie', 'Fixture Movie Thirteen', '#3d5247', '2024', '7.7', '114 min', ['Sci-Fi']),
  item('tt1000014', 'movie', 'Fixture Movie Fourteen', '#544634', '2022', '7.3', '106 min', ['Crime']),
]

const SERIES: FixtureItem[] = [
  item('tt2000001', 'series', 'Fixture Series One', '#4b3a63', '2022', '8.8', '52 min', ['Mystery', 'Drama']),
  item('tt2000002', 'series', 'Fixture Series Two', '#63523a', '2021', '7.9', '34 min', ['Comedy']),
  item('tt2000003', 'series', 'Fixture Series Three', '#335259', '2023', '8.4', '46 min', ['Thriller']),
  item('tt2000004', 'series', 'Fixture Series Four', '#593342', '2024', '8.1', '50 min', ['Sci-Fi']),
  item('tt2000005', 'series', 'Fixture Series Five', '#3f5438', '2025', '8.5', '44 min', ['Drama']),
  item('tt2000006', 'series', 'Fixture Series Six', '#574234', '2023', '7.7', '42 min', ['Crime']),
  item('tt2000007', 'series', 'Fixture Series Seven', '#34475e', '2022', '8.0', '55 min', ['Mystery']),
  item('tt2000008', 'series', 'Fixture Series Eight', '#523c59', '2024', '7.6', '38 min', ['Comedy']),
  item('tt2000009', 'series', 'Fixture Series Nine', '#39574e', '2025', '8.2', '49 min', ['Adventure']),
  item('tt2000010', 'series', 'Fixture Series Ten', '#5e4c36', '2021', '7.8', '45 min', ['Thriller']),
  item('tt2000011', 'series', 'Fixture Series Eleven', '#3c4361', '2024', '8.3', '51 min', ['Drama']),
  item('tt2000012', 'series', 'Fixture Series Twelve', '#593b3b', '2023', '7.5', '40 min', ['Action']),
  item('tt2000013', 'series', 'Fixture Series Thirteen', '#355442', '2025', '8.4', '48 min', ['Sci-Fi']),
  item('tt2000014', 'series', 'Fixture Series Fourteen', '#4f405e', '2022', '7.9', '43 min', ['Crime']),
]

const SEARCH_MOVIES: FixtureItem[] = [
  item('tt3000001', 'movie', 'Fixture Search Movie', '#2f5555', '2025', '8.2', '117 min', ['Adventure']),
]

const SEARCH_SERIES: FixtureItem[] = [
  item('tt3000002', 'series', 'Fixture Search Series', '#553f55', '2024', '8.5', '48 min', ['Drama']),
]

const EPISODES = [
  {
    id: 'tt2000001:1:1',
    name: 'Fixture Pilot',
    season: 1,
    number: 1,
    overview: 'The first fixture episode.',
    released: '2022-01-01T00:00:00.000Z',
  },
  {
    id: 'tt2000001:1:2',
    name: 'Fixture Second',
    season: 1,
    number: 2,
    overview: 'The second fixture episode.',
    released: '2022-01-08T00:00:00.000Z',
  },
  {
    id: 'tt2000001:2:1',
    name: 'Fixture Season Two Premiere',
    season: 2,
    number: 1,
    overview: 'The fixture second-season opener.',
    released: '2023-01-01T00:00:00.000Z',
  },
]

const ALL_ITEMS = [...MOVIES, ...SERIES, ...SEARCH_MOVIES, ...SEARCH_SERIES]
const ITEM_BY_ID = new Map(ALL_ITEMS.map((entry) => [entry.id, entry]))

const STREAMS = [
  {
    name: 'FixtureAddon',
    title: 'Fixture 1080p',
    infoHash: '0123456789abcdef0123456789abcdef01234567',
    fileIdx: 0,
  },
  {
    name: 'FixtureAddon',
    title: 'Fixture 720p',
    infoHash: '89abcdef0123456789abcdef0123456789abcdef',
    fileIdx: 0,
  },
]

const hlsTrailer = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8'
const protectedTrailer = `${APP_ORIGIN}/__fixtures__/protected.mp4`
const caption = `${APP_ORIGIN}/__fixtures__/trailer.srt`

const CINEMETA_MANIFEST = {
  id: 'com.linvo.cinemeta',
  version: '3.0.14',
  name: 'Cinemeta',
  description: 'Fixture catalog addon',
  resources: ['catalog', 'meta'],
  types: ['movie', 'series'],
  idPrefixes: ['tt'],
  catalogs: [
    {
      type: 'movie',
      id: 'top',
      name: 'Popular',
      extra: [{ name: 'search' }, { name: 'skip' }],
      extraSupported: ['search', 'skip'],
    },
    {
      type: 'series',
      id: 'top',
      name: 'Popular',
      extra: [{ name: 'search' }, { name: 'skip' }],
      extraSupported: ['search', 'skip'],
    },
  ],
}

const TORRENTIO_MANIFEST = {
  id: 'com.stremio.torrentio.addon',
  version: '0.0.15',
  name: 'Torrentio',
  description: 'Fixture stream addon',
  resources: [{ name: 'stream', types: ['movie', 'series'], idPrefixes: ['tt'] }],
  types: ['movie', 'series', 'other'],
  catalogs: [],
}

async function fulfillJson(route: Parameters<Parameters<Page['route']>[1]>[0], body: unknown, status = 200): Promise<void> {
  await route.fulfill({
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
    },
    body: JSON.stringify(body),
  })
}

function preview(item: FixtureItem): Record<string, unknown> {
  return {
    id: item.id,
    type: item.type,
    name: item.name,
    poster: item.poster,
    background: item.background,
    description: item.description,
    releaseInfo: item.releaseInfo,
    imdbRating: item.imdbRating,
    runtime: item.runtime,
    genres: item.genres,
  }
}

function meta(item: FixtureItem): Record<string, unknown> {
  return {
    ...preview(item),
    cast: ['Fixture Actor One', 'Fixture Actor Two'],
    director: ['Fixture Director'],
    videos: item.id === SERIES[0].id ? EPISODES : [],
  }
}

async function installFixtures(page: Page, options: FixtureOptions = {}): Promise<void> {
  await page.route(ART_PATTERN, async (route) => {
    const url = new URL(route.request().url())
    const fill = url.searchParams.get('fill') ?? '#31485f'
    const label = url.searchParams.get('label') ?? 'Fixture'
    const width = Number(url.searchParams.get('w') ?? '300')
    const height = Number(url.searchParams.get('h') ?? '450')
    // A missing poster from the artwork proxy is a successful 1px response.
    if (label === 'Fixture Search Series' || (label === 'Fixture Search Movie' && width === 300)) {
      await route.fulfill({ contentType: 'image/svg+xml', body: svgMarkup(1, 1, fill, '') })
      return
    }
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'no-store' },
      body: svgMarkup(width, height, fill, label),
    })
  })

  await page.route(ADDON_PATTERN, async (route) => {
    const requestUrl = new URL(route.request().url())
    const marker = '/_addons/'
    const tail = requestUrl.pathname.includes(marker)
      ? requestUrl.pathname.slice(requestUrl.pathname.indexOf(marker) + marker.length)
      : requestUrl.pathname.replace(/^\//, '')
    const slash = tail.indexOf('/')
    const addon = slash >= 0 ? tail.slice(0, slash) : tail
    const path = slash >= 0 ? tail.slice(slash) : '/'

    if (path === '/manifest.json') {
      await fulfillJson(route, addon === 'torrentio' ? TORRENTIO_MANIFEST : CINEMETA_MANIFEST)
      return
    }

    const catalog = path.match(/^\/catalog\/(movie|series)\/([^/]+)(?:\/([^/]+))?\.json$/)
    if (catalog !== null) {
      const type = catalog[1] as FixtureItem['type']
      const extra = catalog[3] ?? ''
      const isSearch = extra.split('&').some((part) => part.startsWith('search='))
      const mode = isSearch ? (options.search ?? 'ok') : (options.catalogs ?? 'ok')
      await options.catalogGate
      if (mode === 'error') {
        // A well-formed HTTP 200 with an unreadable shape exercises the app's error path
        // without the browser logging a failed resource request.
        await fulfillJson(route, [])
        return
      }
      if (mode === 'empty') {
        await fulfillJson(route, { metas: [] })
        return
      }
      const items = isSearch
        ? type === 'movie' ? SEARCH_MOVIES : SEARCH_SERIES
        : type === 'movie' ? MOVIES : SERIES
      await fulfillJson(route, { metas: items.map(preview) })
      return
    }

    const metaMatch = path.match(/^\/meta\/(movie|series)\/(.+)\.json$/)
    if (metaMatch !== null) {
      const mode = options.meta ?? 'ok'
      if (mode === 'error') {
        await fulfillJson(route, [])
        return
      }
      const found = ITEM_BY_ID.get(metaMatch[2])
      if (mode === 'unavailable' || found === undefined) {
        await fulfillJson(route, { meta: {} })
        return
      }
      await fulfillJson(route, { meta: meta(found) })
      return
    }

    const streamMatch = path.match(/^\/stream\/(movie|series)\/(.+)\.json$/)
    if (streamMatch !== null) {
      const mode = options.streams ?? 'ok'
      if (mode === 'error') {
        await fulfillJson(route, [])
        return
      }
      const playable = { direct: movieUrl, broken: `${APP_ORIGIN}/__fixtures__/broken.mp4`, hls: hlsTrailer, headers: protectedTrailer }
      const streams = mode in playable
        ? [{ title: 'Fixture video', url: playable[mode as keyof typeof playable], subtitles: [{ url: caption, lang: 'eng' }],
            behaviorHints: mode === 'headers' ? { proxyHeaders: { request: { 'X-Fixture-Video': 'play' } } } : undefined }]
        : mode === 'empty' ? [] : STREAMS
      await fulfillJson(route, { streams })
      return
    }

    if (path.startsWith('/subtitles/')) {
      await fulfillJson(route, { subtitles: [] })
      return
    }

    // Unknown addon paths stay quiet instead of producing a 404 console error.
    await fulfillJson(route, {})
  })
}

// ---------------------------------------------------------------------------------------------
// Locators and page helpers
// ---------------------------------------------------------------------------------------------

function heading(page: Page, level: 1 | 2, name: string) {
  return page.getByRole('heading', { level, name, exact: true })
}

function titleCard(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true }).filter({ visible: true }).first()
}

function visibleCards(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true }).filter({ visible: true })
}

function searchInput(page: Page) {
  return page
    .getByRole('searchbox', { name: SEARCH_LABEL })
    .or(page.getByRole('textbox', { name: SEARCH_LABEL }))
    .first()
}

async function openDiscover(page: Page, options: FixtureOptions = {}): Promise<void> {
  await installFixtures(page, options)
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(heading(page, 1, 'Discover')).toBeVisible()
}

async function searchFor(page: Page, query: string): Promise<void> {
  const input = searchInput(page)
  await input.fill(query)
  await input.press('Enter')
  await expect(heading(page, 1, 'Search')).toBeVisible()
}

async function openDetail(page: Page, title: string, options: FixtureOptions = {}): Promise<void> {
  await openDiscover(page, options)
  await titleCard(page, title).click()
  await expect(heading(page, 1, title)).toBeVisible()
}

/**
 * The type control may be a native select, a listbox or a menu; the contract only fixes the
 * trigger name and option labels, so try the roles in order and fall back to plain buttons.
 */
async function pickType(page: Page, label: string): Promise<void> {
  await page.getByRole('button', { name: /^(All titles|Movies|Series)$/ }).first().click()

  for (const candidate of [
    page.getByRole('option', { name: label, exact: true }),
    page.getByRole('menuitem', { name: label, exact: true }),
    page.getByRole('menuitemradio', { name: label, exact: true }),
  ]) {
    if ((await candidate.count()) > 0) {
      await candidate.first().click()
      return
    }
  }

  const buttons = page.getByRole('button', { name: label, exact: true })
  if ((await buttons.count()) > 0) {
    // When the trigger already carries the label, the menu item is the later one.
    await buttons.last().click()
    return
  }
  await page.getByText(label, { exact: true }).last().click()
}

async function expectNoVisibleCard(page: Page, name: string): Promise<void> {
  await expect(visibleCards(page, name)).toHaveCount(0)
}

// ---------------------------------------------------------------------------------------------
// Capture helpers
// ---------------------------------------------------------------------------------------------

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready)
  await page.waitForFunction(() => Array.from(document.images).filter((image) => {
    const rect = image.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight
      && rect.right > 0 && rect.left < window.innerWidth
  }).every((image) => image.complete && image.naturalWidth > 0))
}

type CaptureOptions = {
  /** The app is a fixed shell with its own scrolling main, so captures default to the viewport. */
  fullPage?: boolean
  settle?: boolean
}

async function capture(page: Page, testInfo: TestInfo, name: string, options: CaptureOptions = {}): Promise<void> {
  if (options.settle !== false) await settle(page)
  await page.evaluate(async () => {
    window.scrollTo(0, 0)
    const main = document.querySelector('main')
    if (main) main.scrollTop = 0
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    })
  })
  const directory = join(process.cwd(), 'captures', testInfo.project.name)
  mkdirSync(directory, { recursive: true })
  await page.screenshot({
    path: join(directory, `${name}.png`),
    fullPage: options.fullPage === true,
    animations: 'disabled',
  })
}

/**
 * Live Cinemeta art is proxied by the app through `/_artwork/`, which answers unavailable
 * posters with a 1px placeholder instead of a browser 404. Count only loaded, visible,
 * genuinely-sized proxied posters.
 */
async function realPosterCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    return Array.from(document.querySelectorAll('img')).filter((image) => {
      const rect = image.getBoundingClientRect()
      const visible = rect.width >= 40 && rect.height >= 40 && rect.bottom > 0 && rect.top < window.innerHeight
      const loaded = image.complete && image.naturalWidth > 1
      const proxied = (image.getAttribute('src') ?? '').includes('/_artwork/')
      return visible && loaded && proxied
    }).length
  })
}

// ---------------------------------------------------------------------------------------------
// Console and uncaught-exception guard
// ---------------------------------------------------------------------------------------------

type ConsoleProblem = { text: string; url: string }

let consoleErrors: ConsoleProblem[] = []
let pageErrors: string[] = []

test.beforeEach(async ({ page }) => {
  await page.route(movieUrl, serveMovie)
  consoleErrors = []
  pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ text: message.text(), url: message.location().url })
    }
  })
  page.on('pageerror', (error) => pageErrors.push(error.message))
})

test.afterEach(() => {
  expect(consoleErrors, 'unexpected console errors').toEqual([])
  expect(pageErrors, 'uncaught page errors').toEqual([])
})

// ---------------------------------------------------------------------------------------------
// Discover
// ---------------------------------------------------------------------------------------------

test('the library disclosure keeps collapsed links out of keyboard navigation', async ({ page }, testInfo) => {
  await openDiscover(page)
  await page.getByRole('button', { name: 'Collapse library' }).click()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Together', exact: true })).toBeFocused()
  await capture(page, testInfo, 'discover-collapsed')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByRole('button', { name: 'Expand library' }).click()
  await expect(page.getByRole('link', { name: 'Recently added' })).toBeVisible()
  await expect(page.locator('.sidebar-subnav')).toHaveCSS('transition-duration', '0s')
  await expect(page.locator('.poster-row').first()).toHaveCSS('scroll-behavior', 'auto')
})

test('discover renders fixture rails, dedupes across rails, filters by type and captures', async ({ page }, testInfo) => {
  await openDiscover(page)

  // Search lives inside the sidebar, not in a banner over the content.
  await expect(page.locator('aside.sidebar').getByRole('searchbox', { name: SEARCH_LABEL })).toBeVisible()
  await expect(page.locator('aside.sidebar nav a[href="#discover"]')).toHaveAttribute('aria-current', 'page')

  await expect(heading(page, 2, 'Trending now')).toBeVisible()
  await expect(heading(page, 2, 'Popular movies')).toBeVisible()
  await expect(titleCard(page, 'Fixture Movie One')).toBeVisible()
  await expect(titleCard(page, 'Fixture Series One')).toBeVisible()

  // Zero titles repeat between Trending now and Popular movies.
  const trendingNames = await page.locator('section.rail', { has: heading(page, 2, 'Trending now') })
    .locator('button.poster').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))
  const popularMovieNames = await page.locator('section.rail', { has: heading(page, 2, 'Popular movies') })
    .locator('button.poster').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))
  expect(trendingNames.filter((name) => popularMovieNames.includes(name))).toEqual([])

  // Overflowing rails expose a floating next chevron and scroll when clicked.
  const nextTrending = page.getByRole('button', { name: 'Next trending now titles' })
  await expect(nextTrending).toBeVisible()
  await capture(page, testInfo, 'discover')

  await nextTrending.click()
  await expect(page.getByRole('button', { name: 'Previous trending now titles' })).toBeVisible()

  await pickType(page, 'Movies')
  await expect(titleCard(page, 'Fixture Movie One')).toBeVisible()
  await expectNoVisibleCard(page, 'Fixture Series One')
  await capture(page, testInfo, 'discover-filter-movies')

  await pickType(page, 'Series')
  await expect(titleCard(page, 'Fixture Series One')).toBeVisible()
  await expectNoVisibleCard(page, 'Fixture Movie One')
  await capture(page, testInfo, 'discover-filter-series')

  await pickType(page, 'All titles')
  await expect(titleCard(page, 'Fixture Movie One')).toBeVisible()
  await expect(titleCard(page, 'Fixture Series One')).toBeVisible()
  await capture(page, testInfo, 'discover-filter-all')
})

test('discover keeps saved rows usable during a slow refresh and after a failure', async ({ page }, testInfo) => {
  const options: FixtureOptions = {}
  await openDiscover(page, options)
  await expect(titleCard(page, 'Fixture Movie One')).toBeVisible()
  await page.waitForFunction(async () => (await (await caches.open('tandem-catalog-v1')).keys()).length >= 6)

  let release = () => {}
  options.catalogGate = new Promise<void>((resolve) => { release = resolve })
  options.catalogs = 'error'
  await page.clock.setFixedTime(new Date(Date.now() + 11 * 60_000))
  try {
    await page.reload()
    await expect(titleCard(page, 'Fixture Movie One')).toBeEnabled()
    await expect(titleCard(page, 'Fixture Series One')).toBeVisible()
    await expect(page.locator('.catalog-note')).toHaveCount(0)
  } finally {
    release()
  }
  await expect(page.locator('.catalog-note')).toBeVisible()
  await capture(page, testInfo, 'discover-saved')
  await titleCard(page, 'Fixture Movie One').click()
  await expect(heading(page, 1, 'Fixture Movie One')).toBeVisible()
})

test('discover shows the empty catalog state', async ({ page }, testInfo) => {
  await openDiscover(page, { catalogs: 'empty' })
  await expect(page.getByText('No titles to show', { exact: false })).toBeVisible()
  await capture(page, testInfo, 'discover-empty')
})

test('discover shows the catalog error state', async ({ page }, testInfo) => {
  await openDiscover(page, { catalogs: 'error' })
  await expect(page.getByText('Catalogs could not load', { exact: false })).toBeVisible()
  await capture(page, testInfo, 'discover-error')
})

test('discover holds a loading state before catalogs arrive', async ({ page }, testInfo) => {
  let releaseCatalogs = () => {}
  const catalogGate = new Promise<void>((resolve) => { releaseCatalogs = resolve })
  try {
    await openDiscover(page, { catalogGate })
    await expect(page.getByRole('status', { name: 'Loading trending now' })).toBeVisible()
    await expect(page.getByText('No titles to show')).toHaveCount(0)
    await capture(page, testInfo, 'discover-loading')
  } finally {
    releaseCatalogs()
  }
  await expect(titleCard(page, 'Fixture Movie One')).toBeVisible()
  await capture(page, testInfo, 'discover-loaded')
})

// ---------------------------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------------------------

test('search returns mixed results for a query', async ({ page }, testInfo) => {
  await openDiscover(page)
  await searchFor(page, 'Fixture')

  await expect(titleCard(page, 'Fixture Search Movie')).toBeVisible()
  await expect(titleCard(page, 'Fixture Search Series')).toBeVisible()
  const fallback = titleCard(page, 'Fixture Search Movie').locator('img')
  await expect(fallback).toHaveAttribute('src', /w=1280/)
  await expect(fallback).toHaveClass('is-loaded')
  const missing = titleCard(page, 'Fixture Search Series')
  await expect(missing.locator('img')).toHaveCount(0)
  await expect(missing.locator('.artwork-placeholder-title')).toHaveText('Fixture Search Series')
  await expect(missing.locator('.artwork')).toHaveCSS('background-image', /radial-gradient/)
  await capture(page, testInfo, 'search-results')

  await pickType(page, 'Movies')
  await expect(titleCard(page, 'Fixture Search Movie')).toBeVisible()
  await expectNoVisibleCard(page, 'Fixture Search Series')
  await capture(page, testInfo, 'search-filter-movies')
})

test('search shows the empty state', async ({ page }, testInfo) => {
  await openDiscover(page, { search: 'empty' })
  await searchFor(page, 'zzzz-no-match')
  await expect(page.getByText('No results', { exact: false })).toBeVisible()
  await capture(page, testInfo, 'search-empty')
})

test('search shows the error state', async ({ page }, testInfo) => {
  await openDiscover(page, { search: 'error' })
  await searchFor(page, 'fixture')
  await expect(page.getByText('Search could not load', { exact: false })).toBeVisible()
  await capture(page, testInfo, 'search-error')
})

// ---------------------------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------------------------

test('movie detail shows metadata, posters and returns with Back', async ({ page }, testInfo) => {
  await openDetail(page, 'Fixture Movie One')

  await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeVisible()
  await expect(page.locator('main')).toContainText('2024')
  await expect(page.locator('main')).toContainText('8.1')
  await expect(page.getByText(MOVIES[0].description, { exact: true })).toHaveCount(1)
  await capture(page, testInfo, 'detail-movie')

  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(heading(page, 1, 'Discover')).toBeVisible()
})

test('series detail selects a season and an episode', async ({ page }, testInfo) => {
  await openDetail(page, 'Fixture Series One')

  // Nothing is chosen until an episode is picked. The hero is the series, and
  // Play says which episode it would open.
  const season = page.getByRole('combobox', { name: 'Season' })
  await expect(season).toBeVisible()
  await expect(titleCard(page, 'Fixture Pilot')).toBeVisible()
  await expect(page.locator('.episode-card[data-selected]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Play S1 E1', exact: true })).toBeVisible()

  // Choosing an episode makes the hero that episode, with the way back to the series.
  const secondEpisode = titleCard(page, 'Fixture Second')
  await secondEpisode.click()
  await expect(secondEpisode).toHaveAttribute('aria-pressed', 'true')
  await expect(heading(page, 1, 'Fixture Second')).toBeVisible()
  await expect(page.locator('.detail-crumb-series')).toHaveText('Fixture Series One')
  await expect(page.locator('.detail-tag')).toHaveText('S1 E2')
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Play S1 E1', exact: true })).toHaveCount(0)
  await capture(page, testInfo, 'detail-series-episode')

  // Choosing it again clears the selection and returns to the whole series.
  await secondEpisode.click()
  await expect(secondEpisode).toHaveAttribute('aria-pressed', 'false')
  await expect(heading(page, 1, 'Fixture Series One')).toBeVisible()

  // The play button on a card opens the source picker for that episode, and
  // leaves it selected so the hero and the picker agree.
  await page.getByRole('button', { name: 'Play Fixture Pilot', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Sources', exact: true })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Fixture Series One · Fixture Pilot')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(heading(page, 1, 'Fixture Pilot')).toBeVisible()

  // The series name above the episode title returns to the series as well.
  await page.getByRole('button', { name: 'Fixture Series One', exact: true }).click()
  await expect(heading(page, 1, 'Fixture Series One')).toBeVisible()
  await expect(page.locator('.episode-card[data-selected]')).toHaveCount(0)
  await capture(page, testInfo, 'detail-series')

  await season.selectOption({ index: 1 })
  await expect(titleCard(page, 'Fixture Season Two Premiere')).toBeVisible()
  await expectNoVisibleCard(page, 'Fixture Pilot')
  await capture(page, testInfo, 'detail-series-season-two')
})

test('a series whose hero was scrolled away comes back when an episode is chosen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 560 })
  await openDetail(page, 'Fixture Series One')
  const main = page.locator('main')
  await main.evaluate((element) => { element.scrollTop = 400 })
  expect(await main.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  await titleCard(page, 'Fixture Pilot').click()
  await expect(heading(page, 1, 'Fixture Pilot')).toBeVisible()
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(0)
})

test('Play on an unselected series names the episode it opens, and opens it selected', async ({ page }) => {
  await openDetail(page, 'Fixture Series One')
  await expect(page.getByRole('button', { name: 'Play S1 E1', exact: true })).toBeVisible()
  // Marking the first episode watched moves the default on to the next one.
  await titleCard(page, 'Fixture Pilot').click()
  await page.getByRole('button', { name: 'Mark watched', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Watched', exact: true })).toBeVisible()
  await page.locator('.detail-crumb-series').click()
  await expect(page.getByRole('button', { name: 'Play S1 E2', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Play S1 E2', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Sources', exact: true })
  await expect(dialog).toContainText('Fixture Series One · Fixture Second')
  await expect(page.locator('.detail-tag')).toHaveText('S1 E2')
})

test('detail shows the unavailable state', async ({ page }, testInfo) => {
  await openDiscover(page, { meta: 'unavailable' })
  await titleCard(page, 'Fixture Movie One').click()
  await expect(page.getByText('Title unavailable', { exact: false })).toBeVisible()
  await capture(page, testInfo, 'detail-unavailable')
})

test('detail shows the error state', async ({ page }, testInfo) => {
  await openDiscover(page, { meta: 'error' })
  await titleCard(page, 'Fixture Movie One').click()
  await expect(page.getByText('Details could not load', { exact: false })).toBeVisible()
  await capture(page, testInfo, 'detail-error')
})

// ---------------------------------------------------------------------------------------------
// Sources dialog
// ---------------------------------------------------------------------------------------------

test('Play opens the Sources dialog with fixture streams', async ({ page }, testInfo) => {
  await openDetail(page, 'Fixture Movie One')
  await page.getByRole('button', { name: 'Play', exact: true }).click()

  const dialog = page.getByRole('dialog', { name: 'Sources', exact: true })
  await expect(dialog).toBeVisible()
  const source = dialog.getByRole('button', { name: /Fixture.*1080p/ })
  await expect(source).toBeVisible()
  await expect(dialog.getByRole('button', { name: /Fixture.*720p/ })).toBeVisible()
  const filters = dialog.getByRole('group', { name: 'Filter sources' })
  expect(await filters.evaluate((row) => row.scrollWidth <= row.clientWidth)).toBe(true)
  await source.focus()
  await capture(page, testInfo, 'sources', { fullPage: false })

  await source.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(page.getByText('Torrent sources need the desktop app.')).toBeVisible()
  await expect(page.locator('.player-time--end')).toHaveText('—')
  await capture(page, testInfo, 'player-torrent-error', { fullPage: false })
  await page.getByRole('dialog', { name: 'Player', exact: true }).getByRole('button', { name: 'Back', exact: true }).click()
  await expect(heading(page, 1, 'Fixture Movie One')).toBeVisible()
})

test('Sources dialog shows the empty state', async ({ page }, testInfo) => {
  await openDetail(page, 'Fixture Movie One', { streams: 'empty' })
  await page.getByRole('button', { name: 'Play', exact: true }).click()

  await expect(page.getByRole('dialog', { name: 'Sources', exact: true })).toBeVisible()
  await expect(page.getByText('No sources found', { exact: false })).toBeVisible()
  await capture(page, testInfo, 'sources-empty', { fullPage: false })
})

test('Sources dialog shows the error state', async ({ page }, testInfo) => {
  await openDetail(page, 'Fixture Movie One', { streams: 'error' })
  await page.getByRole('button', { name: 'Play', exact: true }).click()

  await expect(page.getByRole('dialog', { name: 'Sources', exact: true })).toBeVisible()
  await expect(page.getByText('Sources could not load', { exact: false })).toBeVisible()
  await capture(page, testInfo, 'sources-error', { fullPage: false })
})

test('player switches audio selections and previews a seek without jumping', async ({ page }, testInfo) => {
  // Chrome exposes no switchable tracks for this MP4. Supply only the track list,
  // leaving loading, playback, keyboard input and seeking with the video element.
  await page.addInitScript(() => {
    localStorage.setItem('tandem.player-autoplay', 'off')
    const tracks = Object.assign(new EventTarget(), {
      length: 2,
      0: { label: 'Audio 1', language: 'eng', enabled: true },
      1: { label: 'Commentary', language: 'hi', enabled: false },
    })
    Object.defineProperty(HTMLVideoElement.prototype, 'audioTracks', { value: tracks })
  })
  await openDetail(page, 'Fixture Movie One', { streams: 'direct' })
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.getByRole('button', { name: /Fixture video/ }).click()
  const player = page.getByRole('dialog', { name: 'Player', exact: true })
  const seek = player.getByRole('slider', { name: 'Seek' })
  await expect(seek).toBeEnabled()
  const play = player.getByRole('button', { name: 'Play', exact: true })
  await expect(play).toBeVisible()
  const center = await play.evaluate((button) => {
    const rect = button.getBoundingClientRect()
    return Math.hypot(rect.x + rect.width / 2 - innerWidth / 2, rect.y + rect.height / 2 - innerHeight / 2)
  })
  expect(center).toBeLessThan(1)
  await player.getByRole('button', { name: 'Forward 10 seconds' }).click()
  await expect(player.locator('video')).toHaveJSProperty('currentTime', 10)
  await page.keyboard.press('m')
  await expect(player.locator('video')).toHaveJSProperty('muted', true)
  await page.keyboard.press('m')
  await expect(player.locator('video')).toHaveJSProperty('muted', false)
  // The browser queues volumechange. Two shortcuts can arrive before it fires.
  const muted = await player.locator('video').evaluate((video: HTMLVideoElement) => {
    return [1, 2].map(() => {
      video.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }))
      return video.muted
    })
  })
  expect(muted).toEqual([true, false])
  await seek.focus()
  await page.keyboard.down('ArrowRight')
  await expect(player.locator('.player-seek-bubble')).toHaveText('0:11')
  await expect(player.locator('video')).toHaveJSProperty('currentTime', 10)
  await capture(page, testInfo, 'player-scrub')
  await page.keyboard.up('ArrowRight')
  await expect(player.locator('.player-seek-bubble')).toHaveCount(0)
  await expect(player.locator('video')).toHaveJSProperty('currentTime', 11)
  const rail = await seek.boundingBox()
  if (!rail) throw new Error('Seek bar is missing')
  await page.mouse.move(rail.x + rail.width / 2, rail.y + rail.height / 2)
  await expect(player.locator('.player-seek-bubble.is-hover-preview')).toBeVisible()
  await expect(player.locator('.player-rail-hover')).toBeVisible()
  await expect(player.locator('video')).toHaveJSProperty('currentTime', 11)
  await capture(page, testInfo, 'player-seek-hover')
  await page.mouse.down()
  await page.mouse.move(rail.x + rail.width * .75, rail.y + rail.height / 2)
  await expect(player.locator('.player-seek-bubble')).toBeVisible()
  await expect(player.locator('video')).toHaveJSProperty('currentTime', 11)
  const target = Number(await seek.inputValue())
  expect(target).toBeGreaterThan(11)
  await page.mouse.up()
  await expect(player.locator('video')).toHaveJSProperty('currentTime', target)
  await player.getByRole('button', { name: 'Audio', exact: true }).click()
  const audio = page.getByRole('dialog', { name: 'Audio tracks' })
  await audio.getByRole('button', { name: /Commentary Hindi/ }).click()
  await expect(audio.getByRole('button', { name: /English Audio 1/ })).toHaveAttribute('aria-pressed', 'false')
  await expect(audio.getByRole('button', { name: /Commentary Hindi/ })).toHaveAttribute('aria-pressed', 'true')
  await capture(page, testInfo, 'player-audio-selection')
  await page.keyboard.press('Escape')
  await expect(audio).toHaveCount(0)
  await page.keyboard.press('ArrowLeft')
  await expect(player.locator('video')).toHaveJSProperty('currentTime', target - 10)
})

test('picture in picture keeps the controls reachable at desktop window limits', async ({ page }, testInfo) => {
  // Simulate just the window capability. Native always-on-top and restoration require Windows.
  await page.route((url) => url.pathname === '/src/main.tsx', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, body: `
      import { native as pipFixture } from '/src/native/index.ts'
      pipFixture.window.canPictureInPicture = true
      ${await response.text()}` })
  })
  await page.addInitScript(() => localStorage.setItem('tandem.player-autoplay', 'off'))
  await openDetail(page, 'Fixture Movie One', { streams: 'direct' })
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.getByRole('button', { name: /Fixture video/ }).click()
  const player = page.getByRole('dialog', { name: 'Player', exact: true })
  await expect(player.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
  await player.getByRole('button', { name: 'Picture in picture' }).click()
  for (const viewport of [{ width: 424, height: 262 }, { width: 320, height: 180 }]) {
    await page.setViewportSize(viewport)
    await capture(page, testInfo, `player-picture-${viewport.width}`)
    for (const button of await player.locator('.player-chrome button').all()) {
      await expect(button).toBeInViewport({ ratio: 1 })
      await button.click({ trial: true })
    }
    await player.getByRole('button', { name: 'Subtitles' }).click()
    await page.getByRole('button', { name: 'Subtitle appearance' }).click()
    const appearance = page.getByRole('dialog', { name: 'Subtitle appearance' })
    await capture(page, testInfo, `player-picture-appearance-${viewport.width}`)
    await expect(appearance.locator('.preset')).toHaveCount(4)
    expect(await appearance.locator('.preset').evaluateAll((buttons) =>
      buttons.every((button) => button.scrollWidth <= button.clientWidth))).toBe(true)
    const size = appearance.getByRole('slider', { name: 'Size', exact: true })
    await expect(size).toBeInViewport({ ratio: 1 })
    await size.press('End')
    expect(await appearance.locator('.subtitle-scene-captions').evaluate((captions) =>
      captions.scrollHeight <= captions.clientHeight && captions.scrollWidth <= captions.clientWidth)).toBe(true)
    await appearance.getByRole('button', { name: 'Default', exact: true }).click()
    await appearance.getByRole('slider', { name: 'Position', exact: true }).press('Home')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
  }
  await player.getByRole('button', { name: 'Exit picture in picture' }).click()
  await expect(player.getByRole('button', { name: 'Picture in picture', exact: true })).toBeVisible()
})

test('subtitle preview cycles scenes and stays in view at the largest size', async ({ page }, testInfo) => {
  await installFixtures(page)
  await page.goto('/#settings')
  await page.getByRole('button', { name: 'Watching', exact: true }).click()
  await page.getByRole('button', { name: 'Subtitle appearance' }).click()
  const sheet = page.getByRole('dialog', { name: 'Subtitle appearance' })
  const scene = sheet.getByRole('button', { name: /Change preview scene/ })
  await expect(scene).toHaveAccessibleName(/Mixed scene/)
  await expect(sheet.locator('.preset')).toHaveCount(4)
  expect(await sheet.locator('.preset').evaluateAll((buttons) =>
    buttons.every((button) => button.scrollWidth <= button.clientWidth))).toBe(true)
  await scene.click()
  await expect(scene).toHaveAccessibleName(/Bright scene/)
  await sheet.getByRole('slider', { name: 'Size', exact: true }).press('End')
  await capture(page, testInfo, 'settings-preview-bright')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await scene.click()
  await expect(scene).toHaveAccessibleName(/Dark scene/)
  await expect(scene.locator('.is-active')).toHaveCSS('transition-duration', '0s')
  const position = sheet.getByRole('slider', { name: 'Position', exact: true })
  for (const key of ['Home', 'End']) {
    await position.press(key)
    expect(await scene.evaluate((button) => {
      const bounds = button.getBoundingClientRect()
      const text = button.querySelector('.subtitle-scene-line')?.getBoundingClientRect()
      return text !== undefined && text.top >= bounds.top && text.bottom <= bounds.bottom
    })).toBe(true)
  }
  await capture(page, testInfo, 'settings-preview-dark')
  await scene.click()
  await expect(scene).toHaveAccessibleName(/Mixed scene/)
})

test('the direct player responds to shortcuts and keeps its picture behind sheets', async ({ page }, testInfo) => {
  await openDetail(page, 'Fixture Movie One', { streams: 'direct' })
  await page.route(caption, (route) => route.fulfill({
    contentType: 'text/plain',
    body: '1\n00:00:00,000 --> 00:00:30,000\nA quiet morning in the forest.\n',
  }))
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.getByRole('button', { name: /Fixture video/ }).click()
  const player = page.getByRole('dialog', { name: 'Player', exact: true })
  const video = player.locator('video')
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThanOrEqual(2)
  const volume = player.getByRole('slider', { name: 'Volume' })
  await volume.click()
  await volume.press('m')
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.muted)).toBe(true)
  if (await video.evaluate((element: HTMLVideoElement) => element.paused)) await player.press('Space')
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(.1)
  const pause = player.getByRole('button', { name: 'Pause', exact: true })
  await pause.focus()
  await pause.press('f')
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true)
  await pause.press('f')
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false)
  await expect(player.locator('.player-top')).toHaveCSS('opacity', '0')
  await expect(player).toBeFocused()
  await capture(page, testInfo, 'player-immersive')

  await volume.press('Space')
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true)
  const current = await video.evaluate((element: HTMLVideoElement) => element.currentTime)
  await player.press('ArrowRight')
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(current + 9)
  const seek = player.getByRole('slider', { name: 'Seek' })
  await seek.press('f')
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true)
  await player.press('f')
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false)
  // Use the same decoded frame even on a busy runner.
  await video.evaluate((element: HTMLVideoElement) => { element.currentTime = 13 })
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => !element.seeking && element.readyState >= 2)).toBe(true)
  await capture(page, testInfo, 'player-controls')

  await player.getByRole('button', { name: 'Audio', exact: true }).click()
  const audio = page.getByRole('dialog', { name: 'Audio tracks' })
  await expect(audio).toBeVisible()
  await capture(page, testInfo, 'player-audio')
  await audio.getByRole('button', { name: 'Close', exact: true }).click()

  await player.getByRole('button', { name: 'Subtitles', exact: true }).click()
  const subtitles = page.getByRole('dialog', { name: 'Subtitles', exact: true })
  await subtitles.getByRole('button', { name: /^English/ }).click()
  await expect(subtitles.getByRole('button', { name: /^English/ })).toHaveAttribute('aria-pressed', 'true')
  await capture(page, testInfo, 'player-subtitles')
  await subtitles.getByRole('button', { name: 'Subtitle appearance' }).click()
  const appearance = page.getByRole('dialog', { name: 'Subtitle appearance' })
  const presets = appearance.getByRole('group', { name: 'Subtitle preset' }).getByRole('button')
  await expect(presets).toHaveText(['Default', 'Cinema', 'High contrast', 'Minimal'])
  const preview = appearance.locator('.subtitle-preview')
  await expect(appearance.locator('.subtitle-scene')).toBeVisible()
  await appearance.evaluate((dialog) => Promise.all(dialog.getAnimations().map((animation) => animation.finished)))
  const initialY = (await preview.boundingBox())?.y
  await appearance.locator('.subtitle-settings').evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect.poll(async () => (await preview.boundingBox())?.y).toBe(initialY)
  await expect.poll(async () => new Set(await presets.evaluateAll((row) => row.map((button) => button.getBoundingClientRect().top))).size).toBe(1)
  await presets.getByText('High contrast', { exact: true }).click()
  await expect(presets.filter({ hasText: 'High contrast' })).toHaveAttribute('aria-pressed', 'true')
  await appearance.locator('.subtitle-settings').evaluate((element) => { element.scrollTop = 0 })
  await capture(page, testInfo, 'player-subtitle-appearance')
  await appearance.getByRole('button', { name: 'Close', exact: true }).click()
  await subtitles.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.locator('.player-captions')).toContainText('A quiet morning in the forest.')
  const timelineBounds = await player.locator('.player-progress').boundingBox()
  if (!timelineBounds) throw new Error('Timeline is missing')
  await expect.poll(() => page.locator('.player-captions').evaluate((element) =>
    element.getBoundingClientRect().bottom)).toBeLessThan(timelineBounds.y)
  await capture(page, testInfo, 'player-captions')

  await player.getByRole('button', { name: 'Watch together' }).click()
  const together = page.getByRole('dialog', { name: 'Watch together' })
  await expect(together.getByText('Not in a room', { exact: true })).toBeVisible()
  await capture(page, testInfo, 'player-together-idle')
})

test('an unreadable direct stream shows retry and back', async ({ page }, testInfo) => {
  await openDetail(page, 'Fixture Movie One', { streams: 'broken' })
  await page.route('**/broken.mp4', (route) => route.fulfill({ contentType: 'video/mp4', body: 'invalid' }))
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.getByRole('button', { name: /Fixture video/ }).click()
  await expect(page.getByRole('heading', { name: 'Video could not play' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retry video' })).toBeVisible()
  await capture(page, testInfo, 'player-direct-error')
})

test('the player opens a direct stream with addon request headers', async ({ page }) => {
  await openDetail(page, 'Fixture Movie One', { streams: 'headers' })
  await page.route(protectedTrailer, async (route) => {
    expect(route.request().headers()['x-fixture-video']).toBe('play')
    await serveMovie(route)
  })
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.getByRole('button', { name: /Fixture video/ }).click()
  await expect(page.locator('video')).toHaveAttribute('src', /^blob:/)
  await expect.poll(() => page.locator('video').evaluate((element: HTMLVideoElement) => element.videoWidth)).toBeGreaterThan(1)
})

test('the player opens an HLS playlist and fills the buffer', async ({ page }, testInfo) => {
  await openDetail(page, 'Fixture Movie One', { streams: 'hls' })
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.getByRole('button', { name: /Fixture video/ }).click()
  const video = page.locator('video')
  await expect(video).toHaveAttribute('src', /^blob:/)
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) =>
    element.videoWidth > 1 && element.buffered.length > 0), { timeout: 25_000 }).toBe(true)
  await video.evaluate((element: HTMLVideoElement) => { element.pause(); element.currentTime = 20 })
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) =>
    !element.seeking && element.readyState >= 2 && Math.abs(element.currentTime - 20) < .75),
  { timeout: 25_000 }).toBe(true)
  await capture(page, testInfo, 'player-hls')
})

// ---------------------------------------------------------------------------------------------
// Rail entry pages
// ---------------------------------------------------------------------------------------------

test('rail entry pages render and capture', async ({ page }, testInfo) => {
  await openDiscover(page)

  const entries = [
    { label: 'Library', shot: 'rail-library', marker: null },
    { label: 'Together', shot: 'rail-together', marker: null },
    { label: 'Addons', shot: 'rail-addons', marker: 'Cinemeta' },
    { label: 'Settings', shot: 'rail-settings', marker: null },
  ] as const

  await expect(titleCard(page, 'Fixture Movie One')).toBeVisible()
  const main = page.locator('main')
  await main.evaluate((element) => { element.scrollTop = 320 })
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)

  for (const entry of entries) {
    await page.getByRole('link', { name: entry.label, exact: true }).click()
    await expect(heading(page, 1, entry.label)).toBeVisible()
    await expect(page.getByRole('link', { name: entry.label, exact: true })).toBeVisible()
    if (entry.marker !== null) {
      await expect(page.getByText(entry.marker, { exact: false }).first()).toBeVisible()
    }
    expect((await page.locator('body').innerText()).trim().length, `${entry.label} renders content`).toBeGreaterThan(0)
    await capture(page, testInfo, entry.shot)
  }
  await page.getByRole('link', { name: 'Discover', exact: true }).click()
  await expect(heading(page, 1, 'Discover')).toBeVisible()
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(0)
})

test('Settings retries a failed cache clear and remembers autoplay', async ({ page }, testInfo) => {
  await installFixtures(page)
  await page.addInitScript(() => {
    const remove = caches.delete.bind(caches)
    caches.delete = (name) => {
      caches.delete = remove
      return Promise.reject(new Error('Cannot delete ' + name))
    }
  })
  await page.goto('/#settings')
  await page.getByRole('button', { name: 'Playback engine', exact: true }).click()
  const autoplay = page.getByRole('switch', { name: 'Start playback automatically' })
  await autoplay.uncheck()
  await page.getByRole('button', { name: 'Storage', exact: true }).click()
  const clear = page.getByRole('button', { name: /Catalog cache/ })
  await clear.click()
  await expect(page.getByRole('alert')).toHaveText('Could not clear the catalog cache.')
  await capture(page, testInfo, 'settings-cache-error')
  await clear.click()
  await expect(clear).toContainText('Cleared')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await capture(page, testInfo, 'settings-cache-cleared')
  await expect(clear).toContainText('Clear cache')
  await page.reload()
  await page.getByRole('button', { name: 'Playback engine', exact: true }).click()
  await expect(autoplay).not.toBeChecked()
  await page.getByRole('button', { name: 'Browsing', exact: true }).click()
  await page.getByRole('button', { name: /Addons .*enabled/ }).click()
  await expect(heading(page, 1, 'Addons')).toBeVisible()
})

test('a Stremio QR approval signs in and loads the library and mirrored addons', async ({ page }, testInfo) => {
  let approved = false
  let canPullLibrary = false
  const approvalUrl = 'https://link.stremio.com/QALB'
  const authKey = 'tandem-test-session'
  const movie = MOVIES[0]
  const addon = { id: 'fixture.subtitle', name: 'Fixture subtitles', version: '1.0.0', resources: ['subtitles'], types: ['movie'] }
  await installFixtures(page)
  await page.context().route(approvalUrl, (route) => route.fulfill({ contentType: 'text/html', body: '<title>Stremio approval</title>' }))
  await page.route('https://link.stremio.com/api/v2/**', (route) => {
    const url = new URL(route.request().url())
    return fulfillJson(route, url.pathname.endsWith('/create')
      ? { result: { code: 'QALB', link: approvalUrl } }
      : approved ? { authKey } : { error: { code: 101, message: 'Invalid or expired token' } })
  })
  await page.route('https://api.strem.io/api/**', (route) => {
    const operation = new URL(route.request().url()).pathname.split('/').at(-1)
    if (operation === 'loginWithToken') return fulfillJson(route, {
      result: { authKey, user: { _id: 'fixture-account', fullname: 'Tandem Tester', email: 'tester@example.test' } },
    })
    if (operation === 'datastoreGet') return fulfillJson(route, !canPullLibrary ? {
      error: { code: 2, message: 'Library is temporarily unavailable' },
    } : {
      result: [{
        _id: movie.id, type: movie.type, name: movie.name, poster: movie.poster, _mtime: '2026-04-04T00:00:00Z',
        state: { timeOffset: 96_000, duration: 7_200_000, video_id: movie.id },
      }],
    })
    if (operation === 'addonCollectionGet') return fulfillJson(route, {
      result: { addons: [{ transportUrl: 'https://addon.example/manifest.json', manifest: addon }] },
    })
    return fulfillJson(route, { result: { success: true } })
  })
  await page.goto('/#settings')
  await page.getByRole('button', { name: /Stremio account Sign in/ }).click()
  await expect(page.getByRole('img', { name: 'Stremio sign-in QR code' })).toBeVisible()
  await expect(page.getByText('Waiting for Stremio…')).toBeVisible()
  await capture(page, testInfo, 'account-qr')
  const newTab = page.context().waitForEvent('page')
  await page.getByRole('button', { name: 'Open sign-in link' }).click()
  const approval = await newTab
  await expect(approval).toHaveURL(approvalUrl)
  await approval.close()
  approved = true
  const account = page.getByRole('dialog', { name: 'Stremio account' })
  await expect(account.getByText('Tandem Tester', { exact: true })).toBeVisible()
  await capture(page, testInfo, 'account-signed-in')
  expect(await page.evaluate(() => localStorage.getItem('tandem.stremio.auth-key'))).toBe(authKey)
  expect(await page.evaluate(() => localStorage.getItem('tandem.stremio.profile'))).not.toContain(authKey)
  await account.getByRole('button', { name: 'Close account' }).click()
  await page.getByRole('link', { name: 'Library', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('Could not sync your Stremio library.')
  await expect(page.getByRole('heading', { name: 'Your library is empty' })).toHaveCount(0)
  await capture(page, testInfo, 'library-sync-error')
  canPullLibrary = true
  await page.getByRole('button', { name: 'Sync library', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Resume Fixture Movie One' })).toBeVisible()
  await expect(page.getByRole('button', { name: movie.name, exact: true })).toBeVisible()
  await capture(page, testInfo, 'library-synced')
  await page.getByRole('button', { name: 'Resume Fixture Movie One' }).click()
  await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Remove from library' })).toHaveAttribute('aria-pressed', 'true')

  await page.getByRole('link', { name: 'Addons', exact: true }).click()
  await expect(page.getByText(addon.name, { exact: true })).toBeVisible()
  await capture(page, testInfo, 'addons-mirrored')
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: /Stremio account Tandem Tester/ }).click()
  await account.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(account.getByText('Sign out of Stremio on this device?')).toBeVisible()
  await capture(page, testInfo, 'account-sign-out')
  await account.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Sign in to Stremio' })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('tandem.stremio.auth-key'))).toBeNull()
})

test('account linking offers a retry when Stremio returns no link', async ({ page }, testInfo) => {
  await installFixtures(page)
  await page.route('https://link.stremio.com/api/v2/create?*', (route) => fulfillJson(route, { result: {} }))
  await page.goto('/#library')
  await page.getByRole('button', { name: 'Sign in to Stremio' }).click()
  await expect(page.getByRole('button', { name: 'Get a new link' })).toBeVisible()
  await capture(page, testInfo, 'account-link-error')
})

test('addons reorder and community browsing recover from empty and error responses', async ({ page }, testInfo) => {
  await installFixtures(page)
  const manifest = { id: 'all', name: 'Film captions', version: '1.0', resources: ['subtitles'], types: ['all'] }
  const transportUrl = 'https://captions.example/manifest.json'
  let response: unknown = {}
  await page.route('https://api.strem.io/addonscollection.json', (route) => fulfillJson(route, response))
  await page.route(transportUrl, (route) => fulfillJson(route, manifest))
  await page.goto('/#addons')
  await page.getByRole('button', { name: 'Reorder' }).click()
  await page.getByRole('button', { name: 'Move Cinemeta down' }).click()
  const rows = page.getByRole('list', { name: 'Installed addons' }).getByRole('listitem')
  await expect(rows.last()).toContainText('Cinemeta')
  await expect(page.getByRole('complementary', { name: 'Cinemeta details' })).toBeVisible()
  await capture(page, testInfo, 'addons-order')
  await page.reload()
  await expect(rows.last()).toContainText('Cinemeta')
  await page.getByRole('button', { name: 'Browse community addons' }).click()
  const hub = page.getByRole('dialog', { name: 'Community addons' })
  await expect(hub.getByRole('alert')).toBeVisible()
  await capture(page, testInfo, 'addons-community-error')
  response = []
  await hub.getByText('Try again').click()
  await expect(hub.getByText('No addons in the community list')).toBeVisible()
  await capture(page, testInfo, 'addons-community-empty')
  response = [{ transportUrl, manifest }]
  await hub.getByRole('button', { name: 'Refresh' }).click()
  await hub.getByText('Series', { exact: true }).click()
  await hub.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(hub.getByText('Added')).toBeVisible()
  await capture(page, testInfo, 'addons-community')
  await page.keyboard.press('Escape')
  await expect(rows.last()).toContainText(manifest.name)
})

test('addons install from a URL, can be disabled, and can be removed', async ({ page }, testInfo) => {
  await installFixtures(page)
  await page.addInitScript(() => localStorage.setItem('tandem.addons', JSON.stringify({ addons: [] })))
  await page.route('https://addon.example/manifest.json', (route) => fulfillJson(route, {
    id: 'fixture.subtitle', name: 'Fixture subtitles', version: '1.0.0', resources: ['subtitles'], types: ['movie'],
  }))
  await page.goto('/#addons')
  await expect(page.getByText('No addons installed')).toBeVisible()
  await capture(page, testInfo, 'addons-empty')
  await page.getByLabel('Install from a URL').fill('bad link')
  await page.getByRole('button', { name: 'Install addon' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await capture(page, testInfo, 'addons-install-error')
  await page.getByLabel('Install from a URL').fill('https://addon.example/manifest.json')
  await page.getByRole('button', { name: 'Install addon' }).click()
  const enabled = page.getByRole('switch', { name: 'Enable Fixture subtitles' })
  await expect(enabled).toBeChecked()
  await enabled.uncheck()
  await expect(enabled).not.toBeChecked()
  await capture(page, testInfo, 'addons-installed')
  await page.getByRole('button', { name: 'Remove Fixture subtitles' }).click()
  await expect(page.getByRole('dialog', { name: 'Remove Fixture subtitles?' })).toBeVisible()
  await capture(page, testInfo, 'addons-remove')
  await page.getByRole('button', { name: 'Remove addon', exact: true }).click()
  await expect(page.getByText('No addons installed')).toBeVisible()
})

test('a watched mark and a saved film appear in the local library', async ({ page }, testInfo) => {
  await openDetail(page, 'Fixture Movie One')
  await page.getByRole('button', { name: 'Save to library' }).click()
  await page.getByRole('button', { name: 'Mark watched' }).click()
  await expect(page.getByRole('button', { name: 'Watched', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await capture(page, testInfo, 'detail-library')
  await page.getByRole('link', { name: 'Library', exact: true }).click()
  await expect(titleCard(page, 'Fixture Movie One')).toBeVisible()
  await capture(page, testInfo, 'library-local')
})

// ---------------------------------------------------------------------------------------------
// Opening a stream
// ---------------------------------------------------------------------------------------------

test('the player holds the title art until the first frame is on screen', async ({ page }, testInfo) => {
  await openDetail(page, 'Fixture Movie One', { streams: 'direct' })
  // A slow source keeps the opening state observable.
  await page.route(movieUrl, async (route) => {
    await new Promise<void>((resolve) => setTimeout(resolve, 1_500))
    await serveMovie(route)
  })
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.getByRole('button', { name: /Fixture video/ }).click()
  const player = page.getByRole('dialog', { name: 'Player', exact: true })
  const curtain = player.locator('.player-curtain')
  await expect(curtain).toBeVisible()
  await expect(curtain).not.toHaveClass(/is-lifted/)
  await expect(player.locator('.player-transport')).toHaveCount(0)
  await expect(player.getByRole('status')).toContainText('Opening video')
  await expect(page.locator('.player-backdrop img')).toHaveJSProperty('naturalWidth', 1280)
  await capture(page, testInfo, 'player-opening')

  // The art gives way only once a frame exists, and the transport arrives with it.
  await expect(curtain).toHaveClass(/is-lifted/)
  await expect(player.locator('.player-transport')).toBeVisible()
  await expect(player.locator('.player-working')).toHaveCount(0)
  expect(await page.locator('video').evaluate((video: HTMLVideoElement) => video.readyState)).toBeGreaterThanOrEqual(2)
  await capture(page, testInfo, 'player-first-frame')
})

test('a paused start offers the play control as soon as the stream is ready', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('tandem.player-autoplay', 'off'))
  await openDetail(page, 'Fixture Movie One', { streams: 'direct' })
  await page.route(movieUrl, async (route) => {
    await new Promise<void>((resolve) => setTimeout(resolve, 1_500))
    await serveMovie(route)
  })
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.getByRole('button', { name: /Fixture video/ }).click()
  const player = page.getByRole('dialog', { name: 'Player', exact: true })
  const play = player.getByRole('button', { name: 'Play', exact: true })
  // Nothing to press before metadata; the control arrives with it, without a
  // loading notice over a stream that is waiting for the reader.
  await expect(play).toHaveCount(0)
  await expect(play).toBeVisible()
  await expect(player.locator('.player-working')).toHaveCount(0)
})

// ---------------------------------------------------------------------------------------------
// Scrolling
// ---------------------------------------------------------------------------------------------

test('rails keep their overscroll to themselves', async ({ page }) => {
  await openDiscover(page)
  await expect(page.locator('html')).toHaveCSS('overscroll-behavior', 'none')
  await expect(page.locator('main')).toHaveCSS('overscroll-behavior', 'none')
  const rail = page.locator('.poster-row').first()
  await expect(rail).toHaveCSS('overscroll-behavior-x', 'contain')
  // A vertical scroll made over a rail still belongs to the page.
  const main = page.locator('main')
  await rail.hover()
  await page.mouse.wheel(0, 240)
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)

  await openDetail(page, 'Fixture Series One')
  await expect(page.locator('.episode-row')).toHaveCSS('overscroll-behavior-x', 'contain')
  await expect(page.locator('.cast-row')).toHaveCSS('overscroll-behavior-x', 'contain')
})

test('the community addons list scrolls inside its sheet', async ({ page }, testInfo) => {
  await installFixtures(page)
  const hub = Array.from({ length: 40 }, (_, index) => ({
    transportUrl: `https://fixture-${index}.example/manifest.json`,
    manifest: {
      id: `org.example.fixture${index}`, name: `Fixture addon ${index + 1}`, version: '1.0',
      resources: ['subtitles'], types: ['all'],
    },
  }))
  await page.route('https://api.strem.io/addonscollection.json', (route) => fulfillJson(route, hub))
  await page.goto('/#addons')
  await page.getByRole('button', { name: 'Browse community addons' }).click()
  const sheet = page.getByRole('dialog', { name: 'Community addons' })
  const list = sheet.getByRole('list')
  await expect(list.getByRole('listitem')).toHaveCount(40)

  // The sheet stays where it is; the list is the one part that gives.
  expect(await sheet.evaluate((dialog) => {
    const list = dialog.querySelector('.addon-hub-list')
    return {
      sheetStill: dialog.scrollHeight <= dialog.clientHeight && dialog.scrollTop === 0,
      listOverflows: list !== null && list.scrollHeight > list.clientHeight,
    }
  })).toEqual({ sheetStill: true, listOverflows: true })
  const search = sheet.getByRole('searchbox', { name: 'Search addons' })
  const searchBefore = await search.boundingBox()
  await list.hover()
  await page.mouse.wheel(0, 1_200)
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  expect(await search.boundingBox()).toEqual(searchBefore)
  await expect(sheet.getByRole('button', { name: 'Close community addons' })).toBeInViewport()
  await capture(page, testInfo, 'addons-community-scroll')
})

test('Settings keeps the picked category selected and follows the reader between picks', async ({ page }, testInfo) => {
  await installFixtures(page)
  await page.goto('/#settings')
  const current = page.locator('.settings-index-item[aria-current="true"]')
  const thumb = page.locator('.settings-index-thumb')
  const pane = page.locator('.settings-content')
  await expect(current).toHaveText('Stremio & library')

  // The last section cannot reach the top of the pane. The pick is kept anyway,
  // where it used to slip to whichever section sat at the top.
  await page.getByRole('button', { name: 'About', exact: true }).click()
  await expect(current).toHaveText('About')
  await expect(thumb).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 264)')
  await page.waitForTimeout(1_200)
  await expect(current).toHaveText('About')
  expect(await pane.evaluate((element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 1)).toBe(true)
  await capture(page, testInfo, 'settings-about')

  // A pick in the middle glides the pane to its section and stays selected.
  await page.getByRole('button', { name: 'Watching', exact: true }).click()
  await expect(current).toHaveText('Watching')
  await expect(thumb).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 44)')
  await expect.poll(() => page.evaluate(() => {
    const pane = document.querySelector('.settings-content')
    const section = document.getElementById('settings-panel-watching')
    return pane && section ? Math.abs(section.getBoundingClientRect().top - pane.getBoundingClientRect().top) : Infinity
  })).toBeLessThan(2)
  await page.waitForTimeout(1_200)
  await expect(current).toHaveText('Watching')

  // Scrolling by hand moves the marker to whichever section has reached the top of the pane.
  await page.getByRole('button', { name: 'Storage', exact: true }).click()
  await expect(thumb).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 176)')
  await page.waitForTimeout(1_200)
  const endScroll = await pane.evaluate((element) => element.scrollTop)
  await pane.hover()
  await page.mouse.wheel(0, -240)
  await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBeLessThan(endScroll)
  const atTop = await page.evaluate(() => {
    const pane = document.querySelector('.settings-content')
    if (!pane) return null
    const line = pane.getBoundingClientRect().top + Math.min(96, pane.clientHeight * .2)
    const passed = [...pane.querySelectorAll('.settings-pane')].filter((section) => section.getBoundingClientRect().top <= line)
    return passed.at(-1)?.querySelector('h2')?.textContent ?? null
  })
  expect(atTop).not.toBe('Storage')
  await expect(current).toHaveText(atTop ?? '')

  // Back at the very end, the first section still whole at the top of the pane is
  // the one named. A line near the top would keep pointing above it.
  await page.mouse.wheel(0, 800)
  await expect.poll(() => pane.evaluate((element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 1)).toBe(true)
  const atEnd = await page.evaluate(() => {
    const pane = document.querySelector('.settings-content')
    if (!pane) return null
    const top = pane.getBoundingClientRect().top
    const sections = [...pane.querySelectorAll('.settings-pane')]
    const whole = sections.find((section) => section.getBoundingClientRect().top >= top - 1)
    if (whole && whole.getBoundingClientRect().top < top + pane.clientHeight / 2) return whole.querySelector('h2')?.textContent ?? null
    const line = top + Math.min(96, pane.clientHeight * .2)
    const passed = sections.filter((section) => section.getBoundingClientRect().top <= line)
    return passed.at(-1)?.querySelector('h2')?.textContent ?? null
  })
  await expect(current).toHaveText(atEnd ?? '')
})

// ---------------------------------------------------------------------------------------------
// Live integration path: real Cinemeta over the dev proxy
// ---------------------------------------------------------------------------------------------

test.describe('live Cinemeta', () => {
  test.setTimeout(120_000)

  test('discover loads real posters and rails', async ({ page }, testInfo) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await expect(heading(page, 1, 'Discover')).toBeVisible()
    await expect(heading(page, 2, 'Trending now')).toBeVisible()
    await expect(heading(page, 2, 'Popular movies')).toBeVisible()
    await expect
      .poll(async () => realPosterCount(page), { timeout: 45_000 })
      .toBeGreaterThanOrEqual(3)
    await capture(page, testInfo, 'discover-live')
  })

  test('live search opens Interstellar with real detail metadata', async ({ page }, testInfo) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await searchFor(page, 'Interstellar')

    const card = page.getByRole('button', { name: 'Interstellar', exact: true })
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => realPosterCount(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(1)
    await capture(page, testInfo, 'search-live')
    await card.click()

    await expect(heading(page, 1, 'Interstellar')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('main')).toContainText('2014')
    await expect(page.locator('main')).toContainText('Sci-Fi')
    await expect
      .poll(async () => realPosterCount(page), { timeout: 30_000 })
      .toBeGreaterThanOrEqual(1)
    await capture(page, testInfo, 'detail-movie-live')

    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await expect(heading(page, 1, 'Search')).toBeVisible()
    await expect(searchInput(page)).toHaveValue('Interstellar')
  })

  test('live series search opens The Bear with seasons and episodes', async ({ page }, testInfo) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await searchFor(page, 'The Bear')

    // A same-name 1988 film sits in the results, so pick the 2022 series card.
    const card = page.getByRole('button', { name: 'The Bear', exact: true })
      .filter({ hasText: 'Series' })
      .filter({ hasText: '2022' })
      .first()
    await expect(card).toBeVisible({ timeout: 30_000 })
    await card.click()

    await expect(heading(page, 1, 'The Bear')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('main')).toContainText('2022')

    const season = page.getByRole('combobox', { name: 'Season' })
    await expect(season).toBeVisible()
    await season.selectOption({ index: 0 })
    await expect(titleCard(page, 'System')).toBeVisible({ timeout: 15_000 })
    await expect
      .poll(async () => realPosterCount(page), { timeout: 30_000 })
      .toBeGreaterThanOrEqual(1)
    await capture(page, testInfo, 'detail-series-live')
  })
})

test('Settings keeps the category index usable in a narrow window', async ({ page }) => {
  await installFixtures(page)
  await page.setViewportSize({ width: 960, height: 600 })
  await page.goto('/#settings')
  const storage = page.getByRole('button', { name: 'Storage', exact: true })
  await storage.click()
  await expect(page.getByRole('button', { name: /Catalog cache/ })).toBeVisible()
  const back = page.getByRole('button', { name: 'Back to Settings' })
  await expect(back).toBeFocused()
  await back.click()
  await expect(storage).toBeFocused()
  await storage.press('Home')
  await expect(page.getByRole('button', { name: 'Back to Settings' })).toBeFocused()
})
