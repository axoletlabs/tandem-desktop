import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'
import { movieUrl, serveMovie } from './videoFixture'

const hlsUrl = 'https://media.example.test/hls/index.m3u8'
const hlsSegmentUrl = 'https://media.example.test/hls/seg0.ts'
const hlsDir = path.resolve('.tool-cache/web-hls')
const shotsDir = process.env.TANDEM_WEB_SHOTS_DIR
  ? path.resolve(process.env.TANDEM_WEB_SHOTS_DIR)
  : path.resolve('.tool-cache/web-shots')
const captureShots = process.env.TANDEM_WEB_SHOTS === '1'

const artOrigin = 'https://images.metahub.space'

const movies = [
  { id: 'tt9000001', type: 'movie', name: 'Solar Drift', releaseInfo: '2025', imdbRating: '8.4', c1: '#1d3557', c2: '#0b132b' },
  { id: 'tt9000002', type: 'movie', name: 'Harbor Light', releaseInfo: '2024', imdbRating: '7.9', c1: '#2b2d42', c2: '#121420' },
  { id: 'tt9000003', type: 'movie', name: 'Northline', releaseInfo: '2023', imdbRating: '8.1', c1: '#1b4332', c2: '#081c15' },
  { id: 'tt9000004', type: 'movie', name: 'Glass Meridian', releaseInfo: '2025', imdbRating: '7.6', c1: '#3c1642', c2: '#130b1a' },
  { id: 'tt9000005', type: 'movie', name: 'Paper Orbit', releaseInfo: '2022', imdbRating: '7.8', c1: '#3d2c2e', c2: '#171214' },
  { id: 'tt9000006', type: 'movie', name: 'Quiet Signal', releaseInfo: '2024', imdbRating: '8.0', c1: '#16324f', c2: '#0b1320' },
  { id: 'tt9000007', type: 'movie', name: 'Saltwater Line', releaseInfo: '2025', imdbRating: '7.7', c1: '#23395b', c2: '#0f172a' },
  { id: 'tt9000008', type: 'movie', name: 'Amber Station', releaseInfo: '2023', imdbRating: '8.2', c1: '#4a2c2a', c2: '#1a1110' },
  { id: 'tt9000009', type: 'movie', name: 'Midnight Ferry', releaseInfo: '2024', imdbRating: '7.5', c1: '#1b3b4b', c2: '#0b151a' },
  { id: 'tt9000010', type: 'movie', name: 'West Pier', releaseInfo: '2022', imdbRating: '7.4', c1: '#2f3e46', c2: '#141a1d' },
  { id: 'tt9000011', type: 'movie', name: 'Cedar Run', releaseInfo: '2025', imdbRating: '8.0', c1: '#264653', c2: '#0f1c21' },
  { id: 'tt9000012', type: 'movie', name: 'Low Tide', releaseInfo: '2024', imdbRating: '7.8', c1: '#353535', c2: '#141416' },
].map((m) => ({
  ...m,
  poster: `${artOrigin}/poster/medium/${m.id}/img`,
  background: `${artOrigin}/background/medium/${m.id}/img`,
}))

const series = [
  { id: 'tt9100001', type: 'series', name: 'Night Desk', releaseInfo: '2024', imdbRating: '8.7', c1: '#1e293b', c2: '#0f172a' },
  { id: 'tt9100002', type: 'series', name: 'Signal Bay', releaseInfo: '2025', imdbRating: '8.2', c1: '#312e81', c2: '#0f172a' },
  { id: 'tt9100003', type: 'series', name: 'Cold Harbor', releaseInfo: '2023', imdbRating: '7.9', c1: '#1f2937', c2: '#111827' },
  { id: 'tt9100004', type: 'series', name: 'Fifth Floor', releaseInfo: '2024', imdbRating: '8.3', c1: '#27272a', c2: '#111113' },
  { id: 'tt9100005', type: 'series', name: 'Dockside', releaseInfo: '2025', imdbRating: '8.1', c1: '#1f3a3d', c2: '#0d191b' },
  { id: 'tt9100006', type: 'series', name: 'Redline', releaseInfo: '2023', imdbRating: '7.7', c1: '#3b1f2b', c2: '#180d12' },
  { id: 'tt9100007', type: 'series', name: 'Switchyard', releaseInfo: '2024', imdbRating: '8.0', c1: '#2c363f', c2: '#12161a' },
  { id: 'tt9100008', type: 'series', name: 'Dry Dock', releaseInfo: '2025', imdbRating: '8.4', c1: '#243447', c2: '#0e151d' },
  { id: 'tt9100009', type: 'series', name: 'Breakwater', releaseInfo: '2022', imdbRating: '7.6', c1: '#283618', c2: '#12180b' },
  { id: 'tt9100010', type: 'series', name: 'Outer Channel', releaseInfo: '2024', imdbRating: '8.2', c1: '#2b2d42', c2: '#11121c' },
  { id: 'tt9100011', type: 'series', name: 'Tidepool', releaseInfo: '2025', imdbRating: '7.9', c1: '#1d3557', c2: '#0c1626' },
  { id: 'tt9100012', type: 'series', name: 'Watchtower', releaseInfo: '2023', imdbRating: '8.5', c1: '#3a2e39', c2: '#161116' },
].map((s) => ({
  ...s,
  poster: `${artOrigin}/poster/medium/${s.id}/img`,
  background: `${artOrigin}/background/medium/${s.id}/img`,
}))

const allTitles = [...movies, ...series]

function posterSvgMarkup(title: string, year: string, colorA: string, colorB: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450" viewBox="0 0 300 450">`
    + `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${colorA}"/><stop offset="100%" stop-color="${colorB}"/></linearGradient></defs>`
    + `<rect width="300" height="450" fill="url(#g)"/>`
    + `<circle cx="220" cy="110" r="90" fill="#409cff" fill-opacity="0.14"/>`
    + `<text x="24" y="370" fill="#e6e6ea" font-family="system-ui,sans-serif" font-size="26" font-weight="700">${title}</text>`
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

let hlsManifestBytes: Buffer | undefined
let hlsSegmentBytes: Buffer | undefined

test.beforeAll(() => {
  mkdirSync(hlsDir, { recursive: true })
  const m3u8Path = path.join(hlsDir, 'index.m3u8')
  const segPath = path.join(hlsDir, 'seg0.ts')
  if (!existsSync(m3u8Path) || !existsSync(segPath)) {
    execFileSync('ffmpeg', [
      '-y', '-i', path.resolve('tests/fixtures/dusk.mp4'), '-t', '4', '-c', 'copy',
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

async function setupWebFixtures(page: Page) {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`)
  })
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

  await page.route(movieUrl, serveMovie)
  await page.route(hlsUrl, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/vnd.apple.mpegurl',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: hlsManifestBytes ?? '#EXTM3U\n#EXT-X-ENDLIST\n',
    })
  })
  await page.route(hlsSegmentUrl, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'video/mp2t',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: hlsSegmentBytes ?? Buffer.alloc(0),
    })
  })

  await page.route(`${artOrigin}/**`, async (route) => {
    const url = new URL(route.request().url())
    const match = allTitles.find((t) => url.pathname.includes(t.id)) ?? movies[0]
    const isBackdrop = url.pathname.includes('/background/')
    await route.fulfill({
      status: 200,
      contentType: 'image/svg+xml; charset=utf-8',
      headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=3600' },
      body: isBackdrop
        ? backdropSvgMarkup(match.c1, match.c2)
        : posterSvgMarkup(match.name, match.releaseInfo, match.c1, match.c2),
    })
  })

  await page.route('https://v3-cinemeta.strem.io/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.includes('/catalog/movie/')) {
      const searchMatch = url.pathname.match(/search=([^/.]+)/)
      const q = searchMatch ? decodeURIComponent(searchMatch[1]).toLowerCase() : ''
      if (q) {
        await fulfillJson(route, { metas: movies.filter((m) => m.name.toLowerCase().includes(q)) })
        return
      }
      const prefix = url.pathname.includes('imdbRating') ? 'r' : url.pathname.includes('year') ? 'y' : ''
      const metas = prefix
        ? movies.map((m) => ({ ...m, id: `${m.id}${prefix}`, poster: `${artOrigin}/poster/medium/${m.id}/img` }))
        : movies
      await fulfillJson(route, { metas })
      return
    }
    if (url.pathname.includes('/catalog/series/')) {
      const searchMatch = url.pathname.match(/search=([^/.]+)/)
      const q = searchMatch ? decodeURIComponent(searchMatch[1]).toLowerCase() : ''
      if (q) {
        await fulfillJson(route, { metas: series.filter((s) => s.name.toLowerCase().includes(q)) })
        return
      }
      const prefix = url.pathname.includes('imdbRating') ? 'r' : url.pathname.includes('year') ? 'y' : ''
      const metas = prefix
        ? series.map((s) => ({ ...s, id: `${s.id}${prefix}`, poster: `${artOrigin}/poster/medium/${s.id}/img` }))
        : series
      await fulfillJson(route, { metas })
      return
    }
    if (url.pathname.includes('/meta/movie/tt9000001')) {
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
    if (url.pathname.includes('/stream/movie/tt9000001')) {
      await fulfillJson(route, {
        streams: [
          {
            name: 'Debrid+ 1080p',
            title: 'Solar.Drift.2025.1080p.WEB-DL.x264.AAC.mp4\n1.8 GB · Direct',
            url: movieUrl,
            behaviorHints: { cached: true, filename: 'Solar.Drift.2025.1080p.WEB-DL.mp4' },
          },
          {
            name: 'HLS 1080p',
            title: 'Solar.Drift.2025.1080p.HLS.m3u8\n1.4 GB · HLS',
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
            title: 'Solar.Drift.2025.2160p.REMUX.mkv\n👤 420 💾 18.2 GB',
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

test.describe('mocked browse, playback and guest rooms', () => {
  // Block Service Worker in fixture-mocked tests so WebKit keeps routing cross-origin mocks through page.route.
  test.use({ serviceWorkers: 'block' })

  test('responsive shell, browse, search, detail, sources and direct/HLS playback work cleanly', async ({ page }, testInfo) => {
  const errors = await setupWebFixtures(page)
  const project = testInfo.project.name

  await page.addInitScript(() => {
    window.localStorage.setItem('tandem.player-autoplay', 'off')
    const diag = window as unknown as { __cls: number; __clsSources: Array<{ value: number; at: number; sources: string[] }> }
    diag.__cls = 0
    diag.__clsSources = []
    if ('PerformanceObserver' in window) {
      try {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const shift = entry as PerformanceEntry & {
              value?: number
              hadRecentInput?: boolean
              sources?: Array<{ node?: Node; previousRect?: DOMRectInit; currentRect?: DOMRectInit }>
            }
            if (!shift.hadRecentInput && typeof shift.value === 'number') {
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
          }
        }).observe({ type: 'layout-shift', buffered: true })
      } catch {
        // WebKit does not expose the layout-shift observer; CLS is verified on Chromium.
      }
    }
  })

  await page.goto('/web/')
  await expect(page.getByRole('heading', { level: 1, name: 'Discover' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Solar Drift' }).first()).toBeVisible()
  await expect(page.locator('.poster img.is-loaded').first()).toBeVisible()

  const metrics = await page.evaluate(() => {
    const root = document.documentElement
    const paints = performance.getEntriesByType('paint')
    const fp = paints.find((p) => p.name === 'first-paint')?.startTime ?? null
    const fcp = paints.find((p) => p.name === 'first-contentful-paint')?.startTime ?? null
    return {
      shell: root.dataset.shell,
      nav: root.dataset.nav,
      short: root.dataset.short,
      scrollWidth: root.scrollWidth,
      innerWidth: window.innerWidth,
      fp,
      fcp,
      cls: (window as unknown as { __cls?: number }).__cls ?? 0,
      clsSources: (window as unknown as { __clsSources?: unknown[] }).__clsSources ?? [],
    }
  })

  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth)
  if (metrics.cls >= 0.01) console.log(`[cls] ${project} sources: ${JSON.stringify(metrics.clsSources)}`)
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
  } else if (project.includes('1440x900')) {
    expect(metrics.shell).toBe('desktop')
    expect(metrics.nav).toBe('sidebar')
    await expect(page.locator('aside.sidebar')).toBeVisible()
    await expect(page.locator('.mobile-tabbar')).toHaveCount(0)
    await expect(page.locator('.sidebar-item--compact-search')).toBeHidden()
  }

  if (project === 'webkit-390x844' || project === 'webkit-834x1112' || project === 'chromium-1440x900') {
    console.log(`[perf] ${project} FP=${metrics.fp?.toFixed(1) ?? 'n/a'}ms FCP=${metrics.fcp?.toFixed(1) ?? 'n/a'}ms CLS=${metrics.cls.toFixed(4)}`)
    await saveShot(page, `${project}-discover`)
  }

  // Search
  if (metrics.shell === 'mobile') {
    await page.getByRole('link', { name: 'Search' }).click()
    const input = page.getByRole('searchbox', { name: 'Search movies and series' })
    await expect(input).toBeVisible()
    const fontSize = await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    expect(fontSize).toBeGreaterThanOrEqual(16)
    await input.fill('Solar')
  } else {
    const input = page.locator('aside.sidebar').getByRole('searchbox', { name: 'Search movies and series' })
    await input.fill('Solar')
  }
  await expect(page.getByRole('button', { name: 'Solar Drift' }).first()).toBeVisible()

  // Detail
  await page.getByRole('button', { name: 'Solar Drift' }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Solar Drift' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
  if (metrics.shell === 'mobile') {
    await expect(page.locator('.mobile-tabbar')).toHaveCount(0)
    await expect(page.locator('.mobile-rail')).toHaveCount(0)
  }
  const detailOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
  expect(detailOverflow).toBe(true)
  if (project === 'webkit-390x844' || project === 'webkit-834x1112' || project === 'chromium-1440x900') {
    await saveShot(page, `${project}-detail`)
  }

  // Sources sheet: direct/debrid playable, torrent & header-gated MP4 marked Needs desktop app
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const sourcesDialog = page.getByRole('dialog', { name: 'Sources', exact: true })
  await expect(sourcesDialog).toBeVisible()

  const torrentRow = sourcesDialog.getByRole('button', { name: /420 seeds|Torrentio.*Torrent/i })
  await expect(torrentRow).toBeVisible()
  await expect(torrentRow).toHaveAttribute('aria-disabled', 'true')
  await expect(torrentRow).toContainText('Needs desktop app')

  const headerRow = sourcesDialog.getByRole('button', { name: /Header-gated/i })
  await expect(headerRow).toHaveAttribute('aria-disabled', 'true')
  await expect(headerRow).toContainText('Needs desktop app')

  await torrentRow.click({ force: true })
  await expect(sourcesDialog.getByRole('alert')).toContainText('Torrent streams play in Tandem for Windows or Android.')

  if (project === 'webkit-390x844' || project === 'webkit-834x1112' || project === 'chromium-1440x900') {
    await saveShot(page, `${project}-sources`)
  }

  // Direct MP4 playback
  const directRow = sourcesDialog.getByRole('button', { name: /Debrid\+.*Direct/i }).first()
  await expect(directRow).toContainText('Cached')
  await directRow.click()

  const player = page.getByRole('dialog', { name: 'Player', exact: true })
  await expect(player).toBeVisible()
  const video = player.locator('video')
  await expect.poll(async () => video.evaluate((el: HTMLVideoElement) => ({
    playsInline: el.playsInline,
    readyState: el.readyState,
    duration: Number.isFinite(el.duration) ? el.duration : 0,
  }))).toMatchObject({ playsInline: true })
  await expect.poll(async () => video.evaluate((el: HTMLVideoElement) => el.readyState)).toBeGreaterThanOrEqual(1)
  await expect.poll(async () => video.evaluate((el: HTMLVideoElement) => Number.isFinite(el.duration) ? el.duration : 0)).toBeGreaterThan(10)

  if (project === 'webkit-390x844' || project === 'chromium-1440x900') {
    await saveShot(page, `${project}-player`)
  }

  // Switch to HLS source inside Player
  await player.getByRole('button', { name: 'Sources', exact: true }).click()
  const playerSources = page.getByRole('dialog', { name: 'Sources', exact: true })
  await expect(playerSources).toBeVisible()
  await playerSources.getByRole('button', { name: /HLS.*Direct/i }).click()

  const usesNativeHls = await video.evaluate((el: HTMLVideoElement) => {
    const canNative = el.canPlayType('application/vnd.apple.mpegurl') !== ''
      || el.canPlayType('application/x-mpegURL') !== ''
    const isSafari = /AppleWebKit/i.test(navigator.userAgent)
      && !/Chrome|Chromium|CriOS|Edg|OPR|FxiOS|Android/i.test(navigator.userAgent)
    return canNative && (isSafari || typeof MediaSource === 'undefined')
  })

  if (usesNativeHls) {
    await expect.poll(async () => video.evaluate((el: HTMLVideoElement) => el.currentSrc || el.src))
      .toBe(hlsUrl)
  } else {
    await expect.poll(async () => video.evaluate((el: HTMLVideoElement) => el.currentSrc || el.src))
      .toMatch(/^blob:/)
  }
  await expect.poll(async () => video.evaluate((el: HTMLVideoElement) => el.readyState)).toBeGreaterThanOrEqual(1)

  await player.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Solar Drift' })).toBeVisible()

  expect(errors).toEqual([])
})

test('Together is guest-only on web, honors #/join/CODE and handles host torrent rooms', async ({ page }, testInfo) => {
  const errors = await setupWebFixtures(page)
  const project = testInfo.project.name

  await page.routeWebSocket('wss://tandem.axolet.com/relay', (ws) => {
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw)) as { t?: string; code?: string; name?: string }
      if (msg.t === 'join') {
        const code = (msg.code ?? 'ABC123').toUpperCase()
        ws.send(JSON.stringify({
          t: 'room',
          code,
          selfName: msg.name || 'Web Guest',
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
          guests: [{ id: 'guest-1', name: msg.name || 'Web Guest', self: true, connected: true }],
        }))
      }
    })
  })

  await page.goto('/web/#/join/ABC123')
  await expect(page.getByRole('heading', { level: 1, name: 'Together' })).toBeVisible()
  await expect(page.getByLabel('Room code or link')).toHaveValue('ABC123')
  await expect(page.getByText('Hosting a room needs Tandem for Windows or Android.')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Host a room' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Start room' })).toHaveCount(0)

  if (project === 'webkit-390x844' || project === 'webkit-834x1112' || project === 'chromium-1440x900') {
    await saveShot(page, `${project}-together`)
  }

  await page.getByLabel('Your name').fill('Web Guest')
  await page.getByRole('button', { name: 'Join room' }).click()
  await expect(page.getByText("The host is playing a torrent. Browsers can't join this source.")).toBeVisible()
  await expect(page.getByText('The host has nothing playing yet.')).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Player' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Leave room' }).click()
  expect(errors).toEqual([])
  })
})

test('PWA manifest, icons, service worker, offline shell and reduced motion work', async ({ page, context, request }, testInfo) => {
  const project = testInfo.project.name
  test.skip(project !== 'chromium-1440x900' && project !== 'webkit-390x844', 'Run PWA checks once per engine')

  const errors = await setupWebFixtures(page)

  const manifestRes = await request.get('/web/manifest.webmanifest')
  expect(manifestRes.status()).toBe(200)
  const manifest = await manifestRes.json() as {
    name: string
    display: string
    start_url: string
    scope: string
    icons: Array<{ src: string }>
  }
  expect(manifest).toMatchObject({
    name: 'Tandem',
    display: 'standalone',
    start_url: '/web/',
    scope: '/web/',
  })
  for (const icon of manifest.icons) {
    const iconRes = await request.get(icon.src)
    expect(iconRes.status()).toBe(200)
  }
  const appleIconRes = await request.get('/web/icons/apple-touch-icon.png')
  expect(appleIconRes.status()).toBe(200)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/web/#settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  const transitionDuration = await page.locator('button').first().evaluate((el) => getComputedStyle(el).transitionDuration)
  expect(transitionDuration).toBe('0s')

  if (project === 'webkit-390x844') {
    await saveShot(page, `${project}-settings`)
  }

  if (project === 'chromium-1440x900') {
    const swState = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready
      return { scope: reg.scope, active: Boolean(reg.active) }
    })
    expect(swState.active).toBe(true)
    expect(swState.scope).toContain('/web/')

    await page.reload()
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()

    await context.setOffline(true)
    try {
      await page.goto('/web/#settings')
      await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
    } finally {
      await context.setOffline(false)
    }
  }

  expect(errors).toEqual([])
})
