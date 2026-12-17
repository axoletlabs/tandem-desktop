import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'
import { movieUrl, serveMovie } from './videoFixture'
import { tailIndexedMovie } from './relayFixture'

const hlsUrl = 'https://media.example.test/hls/index.m3u8'
const hlsSegmentUrl = 'https://media.example.test/hls/seg0.ts'
const artOrigin = 'https://images.metahub.space'
const hlsDir = path.resolve('.tool-cache/web-hls')
const shotsDir = process.env.TANDEM_WEB_SHOTS_DIR
  ? path.resolve(process.env.TANDEM_WEB_SHOTS_DIR)
  : path.resolve('.tool-cache/web-shots')
const captureShots = process.env.TANDEM_WEB_SHOTS === '1'

interface Title {
  id: string
  type: 'movie' | 'series'
  name: string
  releaseInfo: string
  imdbRating: string
  c1: string
  c2: string
}

function title(index: number, type: 'movie' | 'series', pool: number, name: string, year: string, c1: string, c2: string): Title {
  return { id: `tt${pool}${String(index).padStart(4, '0')}`, type, name, releaseInfo: year, imdbRating: '7.9', c1, c2 }
}

// Popular catalogs feed Trending; the rated and yearly catalogs carry different titles.
const movies: Title[] = [
  title(1, 'movie', 9000, 'Solar Drift', '2025', '#1d3557', '#0b132b'),
  title(2, 'movie', 9000, 'Harbor Light', '2024', '#2b2d42', '#121420'),
  title(3, 'movie', 9000, 'Northline', '2023', '#1b4332', '#081c15'),
  title(4, 'movie', 9000, 'Glass Meridian', '2025', '#3c1642', '#130b1a'),
  title(5, 'movie', 9000, 'Paper Orbit', '2022', '#3d2c2e', '#171214'),
  title(6, 'movie', 9000, 'Quiet Signal', '2024', '#16324f', '#0b1320'),
  title(7, 'movie', 9000, 'Saltwater Line', '2025', '#23395b', '#0f172a'),
  title(8, 'movie', 9000, 'Amber Station', '2023', '#4a2c2a', '#1a1110'),
]
const series: Title[] = [
  title(1, 'series', 9100, 'Night Desk', '2024', '#1e293b', '#0f172a'),
  title(2, 'series', 9100, 'Signal Bay', '2025', '#312e81', '#0f172a'),
  title(3, 'series', 9100, 'Cold Harbor', '2023', '#1f2937', '#111827'),
  title(4, 'series', 9100, 'Fifth Floor', '2024', '#27272a', '#111113'),
  title(5, 'series', 9100, 'Dockside', '2025', '#1f3a3d', '#0d191b'),
  title(6, 'series', 9100, 'Redline', '2023', '#3b1f2b', '#180d12'),
]
const ratedMovies: Title[] = [
  title(1, 'movie', 9200, 'Midnight Ferry', '2024', '#1b3b4b', '#0b151a'),
  title(2, 'movie', 9200, 'West Pier', '2022', '#2f3e46', '#141a1d'),
  title(3, 'movie', 9200, 'Cedar Run', '2025', '#264653', '#0f1c21'),
  title(4, 'movie', 9200, 'Low Tide', '2024', '#353535', '#141416'),
  title(5, 'movie', 9200, 'Stone Field', '2023', '#3d405b', '#16181f'),
  title(6, 'movie', 9200, 'Iron Meadow', '2025', '#4a3f35', '#1c1712'),
]
const ratedSeries: Title[] = [
  title(1, 'series', 9300, 'Switchyard', '2024', '#2c363f', '#12161a'),
  title(2, 'series', 9300, 'Dry Dock', '2025', '#243447', '#0e151d'),
  title(3, 'series', 9300, 'Breakwater', '2022', '#283618', '#12180b'),
  title(4, 'series', 9300, 'Outer Channel', '2024', '#2b2d42', '#11121c'),
  title(5, 'series', 9300, 'Tidepool', '2025', '#1d3557', '#0c1626'),
  title(6, 'series', 9300, 'Watchtower', '2023', '#3a2e39', '#161116'),
]
const known = [...movies, ...series, ...ratedMovies, ...ratedSeries]

const catalogFor = (pathname: string): Title[] => {
  const isSeries = pathname.includes('/series/')
  if (pathname.includes('imdbRating')) return isSeries ? ratedSeries : ratedMovies
  if (pathname.includes('year')) return isSeries ? ratedSeries.slice(0, 4) : ratedMovies.slice(0, 4)
  return isSeries ? series : movies
}

function posterSvgMarkup(name: string, year: string, colorA: string, colorB: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450" viewBox="0 0 300 450">`
    + `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${colorA}"/><stop offset="100%" stop-color="${colorB}"/></linearGradient></defs>`
    + `<rect width="300" height="450" fill="url(#g)"/>`
    + `<circle cx="220" cy="110" r="90" fill="#409cff" fill-opacity="0.14"/>`
    + `<text x="24" y="370" fill="#e6e6ea" font-family="system-ui,sans-serif" font-size="26" font-weight="700">${name}</text>`
    + `<text x="24" y="402" fill="#98989f" font-family="system-ui,sans-serif" font-size="16" font-weight="500">${year}</text>`
    + `</svg>`
}

function backdropSvgMarkup(colorA: string, colorB: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">`
    + `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${colorA}"/><stop offset="62%" stop-color="${colorB}"/><stop offset="100%" stop-color="#0b0b0c"/></linearGradient></defs>`
    + `<rect width="1280" height="720" fill="url(#bg)"/>`
    + `<circle cx="940" cy="240" r="240" fill="#409cff" fill-opacity="0.18"/>`
    + `</svg>`
}

let hlsManifestBytes: Buffer
let hlsSegmentBytes: Buffer

test.beforeAll(() => {
  mkdirSync(hlsDir, { recursive: true })
  const m3u8Path = path.join(hlsDir, 'index.m3u8')
  const segPath = path.join(hlsDir, 'seg0.ts')
  const source = path.resolve('tests/fixtures/dusk.mp4')
  const stale = !existsSync(m3u8Path) || !existsSync(segPath) || statSync(m3u8Path).mtimeMs < statSync(source).mtimeMs
  if (stale) {
    execFileSync('ffmpeg', [
      '-y', '-i', source, '-t', '4', '-c', 'copy',
      '-hls_time', '4', '-hls_list_size', '0',
      '-hls_segment_filename', path.join(hlsDir, 'seg%d.ts'),
      m3u8Path,
    ], { stdio: 'ignore' })
  }
  hlsManifestBytes = readFileSync(m3u8Path)
  hlsSegmentBytes = readFileSync(segPath)
  if (captureShots) mkdirSync(shotsDir, { recursive: true })
})

async function fulfillJson(route: Route, body: unknown) {
  await route.fulfill({
    status: 200,
    contentType: 'application/json; charset=utf-8',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify(body),
  })
}

async function setupWebFixtures(page: Page, options: { serviceWorker?: boolean } = {}) {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    // Under a controlling service worker WebKit routes cross-origin requests past page.route,
    // so the PWA test reaches the real catalogs and logs their missing posters as resource errors.
    if (options.serviceWorker && /Failed to load resource/.test(message.text())) return
    errors.push(`console: ${message.text()}`)
  })
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

  await page.route(movieUrl, serveMovie)
  await page.route(hlsUrl, (route) => route.fulfill({
    status: 200,
    contentType: 'application/vnd.apple.mpegurl',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: hlsManifestBytes,
  }))
  await page.route(hlsSegmentUrl, (route) => route.fulfill({
    status: 200,
    contentType: 'video/mp2t',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: hlsSegmentBytes,
  }))

  await page.route(`${artOrigin}/**`, (route) => {
    const url = new URL(route.request().url())
    const id = url.pathname.match(/tt\d+/)?.[0]
    const match = known.find((entry) => entry.id === id) ?? movies[0]
    const isBackdrop = url.pathname.includes('/background/')
    return route.fulfill({
      status: 200,
      contentType: 'image/svg+xml; charset=utf-8',
      headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=3600' },
      body: isBackdrop ? backdropSvgMarkup(match.c1, match.c2) : posterSvgMarkup(match.name, match.releaseInfo, match.c1, match.c2),
    })
  })

  await page.route('https://v3-cinemeta.strem.io/**', async (route) => {
    const url = new URL(route.request().url())
    const search = url.pathname.match(/search=([^/.]+)/)
    if (url.pathname.includes('/catalog/')) {
      const isSeries = url.pathname.includes('/series/')
      const list = catalogFor(url.pathname)
      const q = search ? decodeURIComponent(search[1]).toLowerCase() : ''
      // The series catalog lands late so Discover exercises its Trending reservation.
      if (!q && isSeries && url.pathname.includes('/top/')) await new Promise((resolve) => setTimeout(resolve, 600))
      const metas = q
        ? [...movies, ...series].filter((entry) => entry.name.toLowerCase().includes(q))
        : list.map((entry) => ({
          ...entry,
          poster: `${artOrigin}/poster/medium/${entry.id}/img`,
          background: `${artOrigin}/background/medium/${entry.id}/img`,
        }))
      await fulfillJson(route, { metas })
      return
    }
    if (url.pathname.includes('/meta/movie/')) {
      await fulfillJson(route, {
        meta: {
          ...movies[0],
          runtime: '118 min',
          genres: ['Sci-Fi', 'Drama'],
          description: 'A deep-space tug crew tracks a quiet distress beacon across the outer belt before the next solar storm arrives.',
          director: ['Elena Vance'],
          cast: ['Marcus Chen', 'Nadia Okafor', 'Samir Patel'],
        },
      })
      return
    }
    await fulfillJson(route, { meta: null })
  })

  await page.route('https://torrentio.strem.fun/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.includes('/stream/movie/')) {
      await fulfillJson(route, {
        streams: [
          {
            name: 'Debrid+ 1080p',
            title: 'Solar.Drift.2025.1080p.WEB-DL.x264.AAC.mp4\n1.8 GB\nDirect',
            url: movieUrl,
            behaviorHints: { cached: true, filename: 'Solar.Drift.2025.1080p.WEB-DL.mp4' },
          },
          {
            name: 'HLS 1080p',
            title: 'Solar.Drift.2025.1080p.HLS.m3u8\n1.4 GB\nHLS',
            url: hlsUrl,
            behaviorHints: { filename: 'Solar.Drift.2025.1080p.HLS.m3u8' },
          },
          {
            name: 'Header-gated 1080p',
            title: 'Solar.Drift.2025.1080p.HeaderLocked.mp4\n2.1 GB',
            url: 'https://locked.example.test/video.mp4',
            behaviorHints: { proxyHeaders: { request: { Authorization: 'Bearer secret' } } },
          },
          {
            name: 'Torrentio 4K',
            title: 'Solar.Drift.2025.2160p.REMUX.mkv\n18.2 GB',
            infoHash: '1111111111111111111111111111111111111111',
            fileIdx: 0,
            sources: ['tracker:udp://tracker.example:1337/announce'],
          },
        ],
      })
      return
    }
    await fulfillJson(route, { streams: [] })
  })

  return errors
}

async function saveShot(page: Page, name: string) {
  if (!captureShots) return
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`), fullPage: false })
}

/** Records every layout shift with its sources so a failure names the element that moved. */
async function instrumentLayoutShifts(page: Page, options: { autoplay?: boolean } = {}) {
  await page.addInitScript((autoplay) => {
    const diag = window as unknown as { __cls: number; __clsSources: unknown[]; __firstVisit: boolean }
    diag.__cls = 0
    diag.__clsSources = []
    diag.__firstVisit = true
    if (!autoplay) window.localStorage.setItem('tandem.player-autoplay', 'off')
    if (!('PerformanceObserver' in window)) return
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & {
            value?: number
            hadRecentInput?: boolean
            sources?: Array<{ node?: Node; previousRect?: DOMRectInit; currentRect?: DOMRectInit }>
          }
          if (shift.hadRecentInput || typeof shift.value !== 'number') continue
          diag.__cls += shift.value
          const rect = (r?: DOMRectInit) => (r ? `${Math.round(r.x ?? 0)},${Math.round(r.y ?? 0)} ${Math.round(r.width ?? 0)}x${Math.round(r.height ?? 0)}` : '?')
          diag.__clsSources.push({
            value: Number(shift.value.toFixed(4)),
            at: Math.round(shift.startTime),
            sources: (shift.sources ?? []).map((source) => {
              const node = source.node as Element | null
              if (!node || typeof node.className !== 'string') return String(node?.nodeName ?? 'null')
              return `${node.tagName.toLowerCase()}.${node.className.split(' ').slice(0, 2).join('.')} ${rect(source.previousRect)} -> ${rect(source.currentRect)}`
            }),
          })
        }
      }).observe({ type: 'layout-shift', buffered: true })
    } catch {
      // Engines without the layout-shift observer report zero; the shell is still checked for overflow.
    }
  }, options.autoplay === true)
}

test.describe('mocked catalogs, playback and guest rooms', () => {
  // Fixtures route cross-origin requests through the page; keep them out from a service worker.
  test.use({ serviceWorkers: 'block' })

  test('browse, search, detail, sources, MP4 and HLS playback work in the Android and desktop shells', async ({ page }, testInfo) => {
    const errors = await setupWebFixtures(page)
    const project = testInfo.project.name
    await instrumentLayoutShifts(page)

    await page.goto('/web/')
    await expect(page.getByRole('heading', { level: 1, name: 'Discover' })).toBeVisible()
    await expect(page.locator('.poster img.is-loaded').first()).toBeVisible()
    // Let every catalog land (the series one arrives late) before measuring shift and overflow.
    await expect(page.locator('.poster.skeleton')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 2, name: 'Trending now' })).toBeVisible()
    await page.waitForTimeout(400)

    // Inter arrives by font-display: swap, so wait for its Latin bold face instead of trusting the pause above.
    // Waiting on that face alone keeps the full Inter files unloaded, which the assertions below expect.
    const fontWaitMs = await page.evaluate(async () => {
      const started = Date.now()
      const latinBold = [...document.fonts].find(
        (face) => face.family.includes('Inter') && face.weight === '700' && face.unicodeRange !== 'U+0-10FFFF',
      )
      if (latinBold?.status === 'unloaded') void latinBold.load().catch(() => undefined)
      await Promise.race([latinBold?.loaded.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 15000))])
      return Date.now() - started
    })
    const metrics = await page.evaluate(() => {
      const root = document.documentElement
      const paints = performance.getEntriesByType('paint').map((entry) => [entry.name, entry.startTime] as const)
      const paint = (name: string) => paints.find(([key]) => key === name)?.[1] ?? null
      const diag = window as unknown as { __cls: number; __clsSources: unknown[] }
      const measure = (family: string) => {
        const span = document.createElement('span')
        span.style.cssText = `position:absolute;white-space:nowrap;visibility:hidden;font:700 34px ${family}`
        span.textContent = 'Discover WMWilm 123'
        document.body.append(span)
        const width = span.getBoundingClientRect().width
        span.remove()
        return width
      }
      const latinBold = [...document.fonts].find(
        (face) => face.family.includes('Inter') && face.weight === '700' && face.unicodeRange !== 'U+0-10FFFF',
      )
      return {
        shell: root.dataset.shell,
        nav: root.dataset.nav,
        short: root.dataset.short,
        scrollWidth: root.scrollWidth,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        fp: paint('first-paint'),
        fcp: paint('first-contentful-paint'),
        cls: diag.__cls,
        clsSources: diag.__clsSources,
        trending: [...document.querySelectorAll('section.rail:first-of-type .poster-name')].map((node) => node.textContent),
        fonts: [...new Set(performance.getEntriesByType('resource')
          .filter((entry) => entry.name.endsWith('.woff2'))
          .map((entry) => entry.name.split('/').pop() ?? ''))],
        // document.fonts.check() stays false while the full Inter faces are unloaded, and is skipped on a
        // machine with a system Inter, so the proof is the subset face's status and the width Inter renders at.
        latinBold: latinBold?.status ?? 'absent',
        interApplied: Math.abs(measure('Inter') - measure('sans-serif')) >= 1,
        faces: [...document.fonts]
          .filter((face) => face.family.includes('Inter'))
          .map((face) => `${face.weight}:${face.status}`)
          .join(' '),
      }
    })

    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth)
    // Discover only downloads the Latin Inter subsets; the full files wait for a title in another script.
    expect(metrics.latinBold, `Inter faces: ${metrics.faces}`).toBe('loaded')
    expect(metrics.interApplied, `Inter faces: ${metrics.faces}`).toBe(true)
    expect(metrics.fonts.length).toBeGreaterThanOrEqual(4)
    expect(metrics.fonts.every((name) => /\.latin-[a-f0-9]+\.woff2$/.test(name))).toBe(true)
    expect(metrics.trending).toEqual([
      'Solar Drift', 'Night Desk', 'Harbor Light', 'Signal Bay', 'Northline',
      'Cold Harbor', 'Glass Meridian', 'Fifth Floor', 'Paper Orbit', 'Dockside',
    ])
    const ms = (value: number | null) => (value === null ? 'n/a' : `${value.toFixed(0)}ms`)
    console.log(`[perf] ${project} FP=${ms(metrics.fp)} FCP=${ms(metrics.fcp)} CLS=${metrics.cls.toFixed(4)} fontWait=${fontWaitMs}ms fonts=${metrics.faces}`)
    if (metrics.cls >= 0.01) console.log(`[cls] ${project} ${JSON.stringify(metrics.clsSources)}`)
    expect(metrics.cls).toBeLessThan(0.01)

    if (project.includes('390x844')) {
      expect(metrics.shell).toBe('mobile')
      expect(metrics.nav).toBe('tabs')
      await expect(page.locator('.mobile-tabbar')).toBeVisible()
      await expect(page.locator('aside.sidebar')).toHaveCount(0)
    } else if (project.includes('932x430')) {
      expect(metrics.shell).toBe('mobile')
      expect(metrics.nav).toBe('rail')
      expect(metrics.short).toBe('true')
      await expect(page.locator('.mobile-rail')).toBeVisible()
    } else if (project.includes('834x1112')) {
      expect(metrics.shell).toBe('mobile')
      expect(metrics.nav).toBe('rail')
      await expect(page.locator('.mobile-rail')).toBeVisible()
    } else {
      expect(metrics.shell).toBe('desktop')
      expect(metrics.nav).toBe('sidebar')
      await expect(page.locator('aside.sidebar')).toBeVisible()
      await expect(page.locator('.mobile-tabbar')).toHaveCount(0)
      await expect(page.locator('.sidebar-item--compact-search')).toBeHidden()
    }
    await saveShot(page, `${project}-discover`)

    // Search: the field lives on the Search tab on phones and in the sidebar on desktop.
    if (metrics.shell === 'mobile') {
      await page.getByRole('link', { name: 'Search' }).click()
      const input = page.getByRole('searchbox', { name: 'Search movies and series' })
      await expect(input).toBeVisible()
      expect(await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16)
      await input.fill('Solar')
    } else {
      await page.locator('aside.sidebar').getByRole('searchbox', { name: 'Search movies and series' }).fill('Solar')
    }
    await expect(page.getByRole('button', { name: 'Solar Drift' }).first()).toBeVisible()
    await saveShot(page, `${project}-search`)

    await page.getByRole('button', { name: 'Solar Drift' }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Solar Drift' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
    if (metrics.shell === 'mobile') {
      await expect(page.locator('.mobile-tabbar')).toHaveCount(0)
      await expect(page.locator('.mobile-rail')).toHaveCount(0)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await saveShot(page, `${project}-detail`)

    // Sources: direct and debrid rows play; torrent and header-gated MP4 rows are listed but
    // disabled. A torrent waits for a paired computer ("Use my computer"), a header-gated file
    // for the desktop app.
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    const sourcesDialog = page.getByRole('dialog', { name: 'Sources', exact: true })
    await expect(sourcesDialog).toBeVisible()
    const torrentRow = sourcesDialog.getByRole('button', { name: /Torrentio · Torrent/ })
    await expect(torrentRow).toHaveAttribute('aria-disabled', 'true')
    await expect(torrentRow).toContainText('Pair your computer')
    const headerRow = sourcesDialog.getByRole('button', { name: /Header-gated/ })
    await expect(headerRow).toHaveAttribute('aria-disabled', 'true')
    await expect(headerRow).toContainText('Needs desktop app')

    if (metrics.shell === 'mobile' && !metrics.short) {
      // A bottom sheet: anchored to the bottom edge, with its grabber.
      const box = await sourcesDialog.boundingBox()
      expect(box).not.toBeNull()
      expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBeGreaterThanOrEqual(metrics.innerHeight - 1)
    }
    // A torrent waits for a paired computer, and the tap says where to pair one; a header-gated
    // file needs the desktop app.
    await torrentRow.click({ force: true })
    await expect(sourcesDialog.getByRole('alert')).toContainText('Pair this phone with your computer first. Open Settings, then Use my computer.')
    await headerRow.click({ force: true })
    await expect(sourcesDialog.getByRole('alert')).toContainText('This stream needs custom headers that browsers cannot send.')
    await saveShot(page, `${project}-sources`)

    const directRow = sourcesDialog.getByRole('button', { name: /Debrid\+ · Direct stream/ }).first()
    await expect(directRow).toContainText('Cached')
    await directRow.click()

    const player = page.getByRole('dialog', { name: 'Player', exact: true })
    await expect(player).toBeVisible()
    const video = player.locator('video')
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.playsInline)).toBe(true)
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.readyState)).toBeGreaterThanOrEqual(1)
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => (Number.isFinite(el.duration) ? el.duration : 0))).toBeGreaterThan(10)
    await saveShot(page, `${project}-player`)

    // HLS: Safari and WebKit play the playlist natively, Chromium and Firefox demux through hls.js.
    await player.getByRole('button', { name: 'Sources', exact: true }).click()
    const playerSources = page.getByRole('dialog', { name: 'Sources', exact: true })
    await playerSources.getByRole('button', { name: /HLS · Direct stream/ }).click()
    const nativeHls = await video.evaluate((el: HTMLVideoElement) => {
      const safari = /AppleWebKit/i.test(navigator.userAgent) && !/Chrome|Chromium|CriOS|Edg|OPR|FxiOS|Android/i.test(navigator.userAgent)
      const canNative = el.canPlayType('application/vnd.apple.mpegurl') !== '' || el.canPlayType('application/x-mpegURL') !== ''
      return canNative && (safari || typeof MediaSource === 'undefined')
    })
    const source = () => video.evaluate((el: HTMLVideoElement) => el.currentSrc || el.src)
    if (nativeHls) await expect.poll(source).toBe(hlsUrl)
    else await expect.poll(source).toMatch(/^blob:/)
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.readyState)).toBeGreaterThanOrEqual(1)

    await player.getByRole('button', { name: 'Back', exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Solar Drift' })).toBeVisible()
    expect(errors).toEqual([])
  })

  test('a guest sees index progress and a format refusal without pairing', async ({ page }, testInfo) => {
    test.skip(!['webkit-390x844', 'chromium-390x844'].includes(testInfo.project.name), 'Runs once per engine')
    await setupWebFixtures(page)
    const engineUrl = 'https://media.example.test/engine/0123456789abcdef0123456789abcdef/media'
    let updateProgress!: () => void
    let changeFile!: () => void
    let finish!: () => void
    const held = new Promise<void>((done) => { finish = done })
    const movie = testInfo.project.name === 'chromium-390x844' ? tailIndexedMovie('mkv') : undefined
    await page.route(engineUrl, async (route) => {
      await held
      if (!movie) return route.abort()
      return route.fulfill({ contentType: 'video/x-matroska', body: movie, headers: { 'Access-Control-Allow-Origin': '*' } })
    })
    await page.routeWebSocket('wss://tandem.axolet.com/relay', (ws) => {
      const state = {
        infoHash: '2'.repeat(40), title: 'Room film', engineUrl, playing: false, position: 0,
        at: Date.now(), filename: 'Film.mkv', indexAtEnd: true, browserPlayable: true, engineProgress: 0.42, seq: 1,
      }
      ws.onMessage((data) => {
        if ((JSON.parse(String(data)) as { t: string }).t === 'join') {
          ws.send(JSON.stringify({ t: 'room', code: 'ABC123', selfName: 'Guest', state }))
        }
      })
      updateProgress = () => ws.send(JSON.stringify({ ...state, t: 'state', engineProgress: 0.75, seq: 2 }))
      changeFile = () => ws.send(JSON.stringify({
        ...state, t: 'state', engineUrl: engineUrl.replace('0123', 'abcd'), filename: 'Other.avi', browserPlayable: false, seq: 3,
      }))
    })
    await page.route(engineUrl.replace('0123', 'abcd'), (route) => route.abort())
    try {
      await page.goto('/web/#/join/ABC123')
      await page.getByLabel('Your name').fill('Guest')
      await page.getByRole('button', { name: 'Join room' }).click()
      const message = page.getByText("This file’s index sits at its end. Playback will start when the index is available.")
      await expect(message).toBeVisible()
      expect(await message.evaluate((el) => {
        const bounds = el.getBoundingClientRect()
        return bounds.left >= 0 && bounds.right <= window.innerWidth && el.scrollWidth <= el.clientWidth
      })).toBe(true)
      await expect(page.getByText('42% downloaded')).toBeVisible()
      updateProgress()
      await expect(page.getByText('75% downloaded')).toBeVisible()
      if (movie) {
        finish()
        const video = page.getByRole('dialog', { name: 'Player', exact: true }).locator('video')
        await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
        await expect(message).toHaveCount(0)
      }
      changeFile()
      await expect(page.getByText("This file's format can't play in a browser. Try another source or open Tandem on desktop.")).toBeVisible()
    } finally { finish() }
  })

  test('Together explains a torrent room and plays the stream when the host shares it', async ({ page }, testInfo) => {
    const errors = await setupWebFixtures(page)
    const project = testInfo.project.name

    const engineUrl = 'https://media.example.test/engine/0123456789abcdef0123456789abcdef/media'
    await page.route(engineUrl, serveMovie)
    let share: () => void
    await page.routeWebSocket('wss://tandem.axolet.com/relay', (ws) => {
      share = () => ws.send(JSON.stringify({
        t: 'state', infoHash: '2'.repeat(40), fileIdx: 0, title: 'Torrent Film', engineUrl,
        playing: false, position: 12, at: Date.now(), seq: 2,
      }))
      ws.onMessage((raw) => {
        const frame = JSON.parse(String(raw)) as { t?: string; code?: string; name?: string }
        if (frame.t !== 'join') return
        ws.send(JSON.stringify({
          t: 'room',
          code: (frame.code ?? 'ABC123').toUpperCase(),
          selfName: frame.name || 'Web Guest',
          state: {
            infoHash: '2222222222222222222222222222222222222222',
            fileIdx: 0,
            title: 'Torrent Film',
            playing: true,
            position: 12,
            at: Date.now(),
            end: false,
            trackers: [],
            buffering: false,
            seq: 1,
          },
        }))
        ws.send(JSON.stringify({
          t: 'roster',
          host: { id: 'host', name: 'Host', connected: true },
          guests: [{ id: 'guest-1', name: frame.name || 'Web Guest', self: true, connected: true }],
        }))
      })
    })

    await page.goto('/web/#/join/ABC123')
    await expect(page.getByRole('heading', { level: 1, name: 'Together' })).toBeVisible()
    await expect(page.getByLabel('Room code or link')).toHaveValue('ABC123')
    await expect(page.getByText('Hosting a room needs Tandem for Windows or Android.')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Host a room' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Start room' })).toHaveCount(0)
    await saveShot(page, `${project}-together`)

    await page.getByLabel('Your name').fill('Web Guest')
    await page.getByRole('button', { name: 'Join room' }).click()
    await expect(page.getByText("The host is playing a torrent. Browsers can't join this source.")).toBeVisible()
    await expect(page.getByText('The host has nothing playing yet.')).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: 'Player' })).toHaveCount(0)

    // A Windows host can finish opening the relay stream after the guest joined.
    share!()
    const player = page.getByRole('dialog', { name: 'Player', exact: true })
    const video = player.locator('video')
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.currentSrc)).toBe(engineUrl)
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeCloseTo(12, 0)
    await player.getByRole('button', { name: 'Back', exact: true }).click()
    await page.getByRole('button', { name: 'Leave room' }).click()
    expect(errors).toEqual([])
  })
})

test.describe('shell matrix', () => {
  test.use({ serviceWorkers: 'block' })

  test('shell and navigation follow the AdaptiveLayout.kt breakpoints across the plan\'s viewport list', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'webkit-390x844' && testInfo.project.name !== 'chromium-1440x900', 'The matrix runs once per engine')
    const errors = await setupWebFixtures(page)
    await page.goto('/web/')
    await expect(page.getByRole('heading', { level: 1, name: 'Discover' })).toBeVisible()

    const cases: ReadonlyArray<[number, number, string, string, string]> = [
      [390, 844, 'mobile', 'tabs', 'false'],
      [430, 932, 'mobile', 'tabs', 'false'],
      [599, 800, 'mobile', 'tabs', 'false'],
      [600, 960, 'mobile', 'rail', 'false'],
      [820, 1180, 'mobile', 'rail', 'false'],
      [839, 900, 'mobile', 'rail', 'false'],
      [840, 800, 'desktop', 'sidebar', 'false'],
      [900, 540, 'desktop', 'sidebar', 'false'],
      [932, 430, 'mobile', 'rail', 'true'],
      [1066, 480, 'mobile', 'rail', 'true'],
      [1280, 800, 'desktop', 'sidebar', 'false'],
      [1920, 1080, 'desktop', 'sidebar', 'false'],
    ]

    for (const [width, height, shell, nav, short] of cases) {
      await page.setViewportSize({ width, height })
      await expect.poll(() => page.evaluate(() => {
        const root = document.documentElement
        return `${root.dataset.shell}/${root.dataset.nav}/${root.dataset.short}`
      }), { message: `${width}x${height} shell` }).toBe(`${shell}/${nav}/${short}`)
      const chrome = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        tabbar: Boolean(document.querySelector('.mobile-tabbar')),
        rail: Boolean(document.querySelector('.mobile-rail')),
        sidebar: Boolean(document.querySelector('aside.sidebar')),
        railWidth: document.querySelector('.mobile-rail')?.getBoundingClientRect().width ?? 0,
      }))
      expect(chrome.overflow, `${width}x${height} horizontal overflow`).toBe(false)
      expect(chrome.tabbar, `${width}x${height} tab bar`).toBe(nav === 'tabs')
      expect(chrome.rail, `${width}x${height} rail`).toBe(nav === 'rail')
      expect(chrome.sidebar, `${width}x${height} sidebar`).toBe(nav === 'sidebar')
      if (nav === 'rail') expect(chrome.railWidth, `${width}x${height} rail width`).toBe(84)
    }

    // A phone rotated to landscape keeps its place: Discover stays Discover and nothing overflows.
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('heading', { level: 1, name: 'Discover' })).toBeVisible()
    expect(errors).toEqual([])
  })
})

test('PWA: manifest, icons, first visit, offline shell and a graceful update', async ({ page, context, request }, testInfo) => {
  const project = testInfo.project.name
  test.skip(project !== 'chromium-1440x900' && project !== 'webkit-390x844', 'PWA checks run once per engine')
  const errors = await setupWebFixtures(page, { serviceWorker: true })
  await instrumentLayoutShifts(page)

  const manifest = await (await request.get('/web/manifest.webmanifest')).json() as {
    name: string
    display: string
    start_url: string
    scope: string
    icons: Array<{ src: string; purpose: string }>
  }
  expect(manifest).toMatchObject({ name: 'Tandem', display: 'standalone', start_url: '/web/', scope: '/web/' })
  expect(manifest.icons.some((icon) => icon.purpose === 'maskable')).toBe(true)
  for (const icon of manifest.icons) expect((await request.get(icon.src)).status()).toBe(200)
  expect((await request.get('/web/icons/apple-touch-icon.png')).status()).toBe(200)

  const html = await (await request.get('/web/')).text()
  expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<script'))
  expect(html).toContain('viewport-fit=cover')
  expect(html).toContain('apple-mobile-web-app-status-bar-style')

  // First visit: the worker claims the page without reloading it.
  await page.goto('/web/#settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.waitForTimeout(800)
  expect(await page.evaluate(() => (window as unknown as { __firstVisit: boolean }).__firstVisit)).toBe(true)
  const scopeUrl = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope)
  expect(scopeUrl).toContain('/web/')

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  expect(await page.locator('button').first().evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s')
  await saveShot(page, `${project}-settings`)

  // Offline: the shell loads from the cache, and the offline page answers when the shell is gone.
  await context.setOffline(true)
  try {
    await page.goto('/web/#together')
    await expect(page.getByRole('heading', { level: 1, name: 'Together' })).toBeVisible()
    await page.evaluate(async () => {
      const cache = await caches.open((await caches.keys()).find((key) => key.startsWith('tandem-shell-'))!)
      await cache.delete('/web/index.html')
    })
    await page.goto('/web/index.html')
    await expect(page.getByRole('heading', { level: 1, name: 'You are offline' })).toBeVisible()
  } finally {
    await context.setOffline(false)
  }
  await page.goto('/web/#settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()

  // Update: a new build waits, says so, and replaces the page only when the user taps Reload.
  // A fresh id per run keeps this independent of an override left by an earlier project.
  const nextBuild = randomBytes(6).toString('hex')
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.waitForTimeout(300)
  expect((await request.post('/__test__/sw-build', { data: nextBuild })).status()).toBe(204)
  await page.evaluate(async () => { void (await navigator.serviceWorker.getRegistration())?.update() })
  await expect.poll(() => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration()
    return {
      installing: registration?.installing?.state ?? null,
      waiting: registration?.waiting?.state ?? null,
      active: registration?.active?.state ?? null,
      controller: Boolean(navigator.serviceWorker.controller),
      notice: document.body.textContent?.includes('A new version is ready') ?? false,
    }
  }), { timeout: 20_000, intervals: [250, 500, 1000] }).toEqual({
    installing: null,
    waiting: 'installed',
    active: 'activated',
    controller: true,
    notice: true,
  })

  await page.locator('aside.sidebar, .mobile-tabbar').getByRole('link', { name: 'Discover' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Discover' })).toBeVisible()
  const banner = page.locator('.pwa-update-banner')
  await expect(banner).toContainText('A new version is ready')
  await page.waitForTimeout(600)
  await expect(banner).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { __firstVisit: boolean }).__firstVisit)).toBe(true)
  await banner.getByRole('button', { name: 'Reload', exact: true }).click()
  await expect(page.locator('.pwa-update-banner')).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1, name: 'Discover' })).toBeVisible()
  const shellCaches = await page.evaluate(async () => (await caches.keys()).filter((key) => key.startsWith('tandem-shell-')))
  expect(shellCaches).toEqual([`tandem-shell-${nextBuild}`])

  expect(errors).toEqual([])
})
