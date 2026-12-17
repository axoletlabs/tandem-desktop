import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import { startRelay, tailIndexedMovie } from './relayFixture'
import type { FakeRelay } from './relayFixture'
import { movieUrl, serveMovie } from './videoFixture'

/** "Use my computer" on the HTTPS site through a stand-in relay on the fixed address the web build was given. */
const artOrigin = 'https://images.metahub.space'
const infoHash = '1'.repeat(40)
const unpaired = 'Pair this phone with your computer first. Open Settings, then Use my computer.'
const offline = 'Your computer stopped responding. Check that Tandem is open on it.'
const engineOffline = 'Your computer is offline.'
const relayMedia = /^http:\/\/127\.0\.0\.1:4180\/engine\/[0-9a-f]{32}\/media$/
const projects = ['webkit-390x844', 'chromium-390x844']
const tokenKey = 'tandem.relay-engine-token'

const json = (route: Route, body: unknown) => route.fulfill({
  status: 200, contentType: 'application/json; charset=utf-8',
  headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body),
})

async function stubCatalogs(page: Page, filename?: string) {
  const movie = { id: 'tt90000001', type: 'movie', name: 'Solar Drift', releaseInfo: '2025', imdbRating: '7.9',
    poster: `${artOrigin}/poster/medium/tt90000001/img`, background: `${artOrigin}/background/medium/tt90000001/img` }
  await page.route(movieUrl, serveMovie)
  await page.route(`${artOrigin}/**`, (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml',
    headers: { 'Access-Control-Allow-Origin': '*' }, body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="15"><rect width="10" height="15" fill="#1d3557"/></svg>' }))
  await page.route('https://v3-cinemeta.strem.io/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname.includes('/catalog/')) return json(route, { metas: [movie] })
    if (pathname.includes('/meta/movie/')) return json(route, { meta: { ...movie, runtime: '118 min', genres: ['Sci-Fi'], description: 'A deep-space tug crew tracks a quiet distress beacon.' } })
    return json(route, { meta: null })
  })
  await page.route('https://torrentio.strem.fun/**', (route) => json(route, { streams: [
    { name: 'Debrid+ 1080p', title: 'Solar.Drift.2025.1080p.WEB-DL.x264.AAC.mp4\n1.8 GB\nDirect', url: movieUrl,
      behaviorHints: { cached: true, filename: 'Solar.Drift.2025.1080p.WEB-DL.mp4' } },
    { name: 'Torrentio 4K', title: 'Solar.Drift.2025.2160p.REMUX.mkv\n18.2 GB', infoHash, fileIdx: 0,
      ...(filename ? { behaviorHints: { filename } } : {}), sources: ['tracker:udp://tracker.example:1337/announce'] },
  ] }))
}

async function goHome(page: Page, reload = false) {
  await page.goto('/web/#/')
  if (reload) await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Discover' })).toBeVisible()
}

async function openSources(page: Page) {
  await page.getByRole('button', { name: 'Solar Drift' }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Solar Drift' })).toBeVisible()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const sources = page.getByRole('dialog', { name: 'Sources', exact: true })
  await expect(sources).toBeVisible()
  return sources
}

async function openComputerSettings(page: Page) {
  await page.goto('/web/#settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  await page.getByRole('button', { name: 'Use my computer' }).click()
  const pane = page.locator('#settings-panel-computer')
  await expect(pane).toBeVisible()
  return pane
}

const wrongCode = (code: string) => (code === '000000' ? '999999' : '000000')
const torrentRow = (scope: Page | Locator) => scope.getByRole('button', { name: /Torrentio · Torrent/ })
const directRow = (scope: Page | Locator) => scope.getByRole('button', { name: /Debrid\+ · Direct stream/ })

async function showControls(page: Page) {
  await page.mouse.move(30, 220)
  await page.mouse.move(110, 260)
}

async function playerBack(page: Page) {
  const player = page.getByRole('dialog', { name: 'Player', exact: true })
  await showControls(page)
  await player.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(player).toHaveCount(0)
}

async function pair(page: Page, relay: FakeRelay): Promise<Locator> {
  const pane = await openComputerSettings(page)
  await expect(pane.getByRole('status')).toHaveText('Not paired')
  const code = pane.getByLabel('Pairing code')
  await code.fill(wrongCode(relay.code))
  await pane.getByRole('button', { name: 'Pair', exact: true }).click()
  await expect(pane.getByRole('alert')).toHaveText('That code is wrong or has expired.')
  await code.fill(relay.code)
  await pane.getByRole('button', { name: 'Pair', exact: true }).click()
  await expect(pane.getByRole('status')).toHaveText('Paired with DESKTOP-7')
  await expect(code).toHaveCount(0)
  return pane
}

async function playing(page: Page, url: RegExp) {
  const player = page.getByRole('dialog', { name: 'Player', exact: true })
  await expect(player).toBeVisible()
  const video = player.locator('video')
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.currentSrc || el.src)).toMatch(url)
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.readyState), { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => (Number.isFinite(el.duration) ? el.duration : 0))).toBeGreaterThan(10)
  return player
}

async function pairAndPlay(page: Page, relay: FakeRelay) {
  await pair(page, relay)
  await goHome(page)
  const sources = await openSources(page)
  await torrentRow(sources).click()
  return playing(page, relayMedia)
}

test.describe('Use my computer through the relay', () => {
  test.use({ serviceWorkers: 'block' })

  test('a tail-indexed MP4 explains the wait and plays as soon as the index arrives', async ({ page }, testInfo) => {
    test.skip(!projects.includes(testInfo.project.name), 'Runs once per engine')
    const movie = tailIndexedMovie()
    expect(movie.indexOf('mdat')).toBeGreaterThan(0)
    expect(movie.indexOf('moov')).toBeGreaterThan(movie.length / 2)
    let releaseDownload!: () => void
    let releaseIndex!: () => void
    const options = {
      movie, file: { indexAtEnd: true, browserPlayable: true }, progress: 0.37,
      waitForDownload: new Promise<void>((done) => { releaseDownload = done }),
      waitForIndex: new Promise<void>((done) => { releaseIndex = done }),
    }
    const relay = await startRelay(options)
    try {
      await stubCatalogs(page, 'Film.mp4')
      await pair(page, relay)
      await goHome(page)
      await torrentRow(await openSources(page)).click()
      const player = page.getByRole('dialog', { name: 'Player', exact: true })
      const message = player.getByText("This file’s index sits at its end. Playback will start when the index is available.")
      // Both browsers seek to the tail when it is available. Model a slow tail in
      // Chromium and a ready one in WebKit. Neither gets the middle of the file.
      if (testInfo.project.name.startsWith('chromium')) {
        await expect(message).toBeVisible()
        await expect(player.getByText('37% downloaded')).toBeVisible()
        options.progress = 0.63
        await expect(player.getByText('63% downloaded')).toBeVisible()
        await expect(player.locator('video')).toHaveJSProperty('readyState', 0)
      }
      releaseIndex()
      await playing(page, relayMedia)
      expect(relay.media.some(({ range }) => Number(range?.match(/^bytes=(\d+)-/)?.[1]) > movie.length / 2)).toBe(true)
      await expect(message).toHaveCount(0)
    } finally {
      releaseIndex()
      releaseDownload()
      await relay.close()
    }
  })

  test('Matroska with Cues at the end shows progress and plays in Chromium', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Chrome phone and desktop')
    const movie = tailIndexedMovie('mkv')
    expect(movie.subarray(0, 4).toString('hex')).toBe('1a45dfa3')
    expect(movie.subarray(0, 40).includes('matroska')).toBe(true)
    const cues = Buffer.from('1c53bb6b', 'hex')
    // FFmpeg also writes a SeekHead reference to the same ID near the beginning.
    expect(movie.lastIndexOf(cues)).toBeGreaterThan(Math.max(256 * 1024, movie.length - 4096))
    let release!: () => void
    const relay = await startRelay({
      movie, mime: 'video/x-matroska', file: { indexAtEnd: true, browserPlayable: true }, progress: 0.37,
      waitForTracks: new Promise<void>((done) => { release = done }),
    })
    try {
      await stubCatalogs(page, 'Film.mkv')
      await pair(page, relay)
      await goHome(page)
      await torrentRow(await openSources(page)).click()
      const message = page.getByText('This file’s index sits at its end. Playback will start when the index is available.')
      await expect(message).toBeVisible()
      await expect(page.getByText('37% downloaded')).toBeVisible()
      await expect.poll(() => relay.media.some(r => r.method === 'GET' && r.status === 206)).toBe(true)
      release()
      const player = await playing(page, relayMedia)
      await expect(message).toHaveCount(0)
      const video = player.locator('video')
      await video.evaluate((v: HTMLVideoElement) => v.play())
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0)
    } finally {
      release()
      await relay.close()
    }
  })

  test('WebKit without Matroska support reports the video element’s format error', async ({ playwright }, testInfo) => {
    test.skip(testInfo.project.name !== 'webkit-390x844', 'One WebKit phone without a Matroska demuxer')
    // Linux WebKit can play MKV through GStreamer. Disable that demuxer only for
    // this browser process to exercise a real media error, as on iOS Safari.
    const browser = await playwright.webkit.launch({
      env: { ...process.env, GST_PLUGIN_FEATURE_RANK: 'matroskademux:NONE' },
    })
    try {
      const { viewport, userAgent, isMobile, hasTouch } = testInfo.project.use
      const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL, viewport, userAgent, isMobile, hasTouch, serviceWorkers: 'block' })
      const relay = await startRelay({
        movie: tailIndexedMovie('mkv'), mime: 'video/x-matroska', file: { indexAtEnd: true, browserPlayable: true },
      })
      try {
        await stubCatalogs(page, 'Film.mkv')
        await pair(page, relay)
        await goHome(page)
        await torrentRow(await openSources(page)).click()
        await expect(page.getByText("This file's format can't play in a browser. Try another source or open Tandem on desktop.")).toBeVisible()
        expect(relay.media.some(r => r.method === 'GET')).toBe(true)
        const video = page.getByRole('dialog', { name: 'Player', exact: true }).locator('video')
        expect(await video.evaluate((v: HTMLVideoElement) => v.error?.code)).toBe(4)
      } finally { await relay.close() }
    } finally { await browser.close() }
  })

  test('a confirmed AVI is stopped before the browser asks for media', async ({ page }, testInfo) => {
    test.skip(!projects.includes(testInfo.project.name), 'Runs once per engine')
    const relay = await startRelay({ mime: 'video/x-msvideo', file: { browserPlayable: false } })
    try {
      await stubCatalogs(page, 'Film.avi')
      await pair(page, relay)
      await goHome(page)
      await torrentRow(await openSources(page)).click()
      await expect(page.getByText("This file's format can't play in a browser. Try another source or open Tandem on desktop.")).toBeVisible()
      await expect.poll(() => relay.stopped.length).toBe(1)
      expect(relay.media).toHaveLength(0)
      expect(relay.calls.find(call => call.method === 'POST' && call.path === '/engine/streams')?.body).toMatchObject({ filename: 'Film.avi' })
    } finally { await relay.close() }
  })

  test('pairs by code and plays a torrent through the relay', async ({ page }, testInfo) => {
    test.skip(!projects.includes(testInfo.project.name), 'Runs once per engine')
    const relay = await startRelay()
    try {
      await stubCatalogs(page)
      await goHome(page)
      let sources = await openSources(page)
      await expect(torrentRow(sources)).toHaveAttribute('aria-disabled', 'true')
      await expect(torrentRow(sources)).toContainText('Pair your computer')
      await expect(directRow(sources)).not.toHaveAttribute('aria-disabled')
      await expect(directRow(sources)).not.toContainText('Pair your computer')
      await torrentRow(sources).click({ force: true })
      await expect(sources.getByRole('alert')).toHaveText(unpaired)
      expect(relay.calls).toHaveLength(0)
      await pair(page, relay)
      const pairings = relay.calls.filter((call) => call.method === 'POST' && call.path === '/engine/pair')
      const sent = pairings.map((call) => call.body as { code?: string; name?: string })
      const device = testInfo.project.name.startsWith('webkit') ? 'iPhone' : 'Linux'
      expect(sent).toEqual([{ code: wrongCode(relay.code), name: device }, { code: relay.code, name: device }])
      expect(relay.calls.every((call) => call.token === undefined)).toBe(true)
      expect(relay.tokens).toHaveLength(1)
      const token = relay.tokens[0]
      await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), tokenKey)).toBe(token)

      await goHome(page)
      sources = await openSources(page)
      await expect(torrentRow(sources)).not.toHaveAttribute('aria-disabled', { timeout: 10_000 })
      await torrentRow(sources).click()
      const player = await playing(page, relayMedia)
      await expect.poll(() => relay.streams.size).toBe(1)
      const [id, stream] = [...relay.streams.entries()][0]
      expect(stream.magnet).toContain(`urn:btih:${infoHash}`)
      expect(stream).toMatchObject({ fileIdx: 0, filename: null })
      expect(relay.calls.find((call) => call.method === 'POST' && call.path === '/engine/streams')?.token).toBe(token)
      await expect.poll(() => stream.polls).toBeGreaterThanOrEqual(2)
      expect(relay.calls.filter((call) => call.method === 'GET' && call.path === `/engine/streams/${id}` && call.token === token).length).toBeGreaterThanOrEqual(2)
      // WebKit fetches the small file whole; a forward tap makes it ask for a byte range.
      await showControls(page)
      await player.getByRole('button', { name: 'Forward 10 seconds' }).click()
      await expect.poll(() => relay.media.some((request) => request.id === id && request.range !== undefined && request.status === 206 && request.bytes > 0), { timeout: 10_000 }).toBe(true)
      await playerBack(page)
      await expect.poll(() => relay.stopped).toContain(id)
      expect(relay.streams.has(id)).toBe(false)
      expect(relay.calls.some((call) => call.method === 'DELETE' && call.path === `/engine/streams/${id}` && call.token === token)).toBe(true)
    } finally { await relay.close() }
  })

  test('a silent relay ends the stream and Try again brings the pairing back', async ({ page }, testInfo) => {
    test.skip(!projects.includes(testInfo.project.name), 'Runs once per engine')
    const relay = await startRelay()
    try {
      await stubCatalogs(page)
      await goHome(page)
      const player = await pairAndPlay(page, relay)
      relay.setSleeping(true)
      await expect(player.getByText(offline)).toBeVisible({ timeout: 20_000 })
      await playerBack(page)
      await goHome(page)
      const sources = await openSources(page)
      await expect(torrentRow(sources)).toHaveAttribute('aria-disabled', 'true')
      await expect(torrentRow(sources)).toContainText('Computer not responding')
      await torrentRow(sources).click({ force: true })
      await expect(sources.getByRole('alert')).toHaveText(offline)
      const pane = await openComputerSettings(page)
      await expect(pane.getByRole('status')).toHaveText('Not responding')
      relay.setSleeping(false)
      await pane.getByRole('button', { name: 'Try again' }).click()
      await expect(pane.getByRole('status')).toHaveText('Paired with DESKTOP-7')
    } finally { await relay.close() }
  })

  test('a computer away mid-play is named, and Try again repairs it once it is back', async ({ page }, testInfo) => {
    test.skip(!projects.includes(testInfo.project.name), 'Runs once per engine')
    const relay = await startRelay()
    try {
      await stubCatalogs(page)
      await goHome(page)
      const player = await pairAndPlay(page, relay)
      relay.setEngineOnline(false)
      await expect(player.getByText(engineOffline)).toBeVisible({ timeout: 5_000 })
      await playerBack(page)
      // The 410 ended this stream only; reopening the app checks again and names the computer offline.
      await goHome(page, true)
      const sources = await openSources(page)
      await expect(torrentRow(sources)).toHaveAttribute('aria-disabled', 'true')
      await expect(torrentRow(sources)).toContainText('Computer offline')
      await torrentRow(sources).click({ force: true })
      await expect(sources.getByRole('alert')).toHaveText(engineOffline)
      const pane = await openComputerSettings(page)
      await expect(pane.getByRole('status')).toHaveText('Computer offline')
      relay.setEngineOnline(true)
      await pane.getByRole('button', { name: 'Try again' }).click()
      await expect(pane.getByRole('status')).toHaveText('Paired with DESKTOP-7')
    } finally { await relay.close() }
  })

  test('Forget this computer ends the pairing and later requests carry no bearer', async ({ page }, testInfo) => {
    test.skip(!projects.includes(testInfo.project.name), 'Runs once per engine')
    const relay = await startRelay()
    try {
      await stubCatalogs(page)
      await goHome(page)
      const pane = await pair(page, relay)
      const token = relay.tokens[0]
      await pane.getByRole('button', { name: /Forget this computer/ }).click()
      await expect(pane.getByRole('status')).toHaveText('Not paired')
      await expect(pane.getByLabel('Pairing code')).toBeVisible()
      expect(relay.calls.find((call) => call.method === 'DELETE' && call.path === '/engine/pair')?.token).toBe(token)
      await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), tokenKey)).toBeNull()
      await goHome(page)
      const sources = await openSources(page)
      await expect(torrentRow(sources)).toHaveAttribute('aria-disabled', 'true')
      await expect(torrentRow(sources)).toContainText('Pair your computer')
      await torrentRow(sources).click({ force: true })
      await expect(sources.getByRole('alert')).toHaveText(unpaired)
      const afterForget = relay.calls.length
      const again = await openComputerSettings(page)
      await expect(again.getByRole('status')).toHaveText('Not paired')
      await again.getByLabel('Pairing code').fill(wrongCode(relay.code))
      await again.getByRole('button', { name: 'Pair', exact: true }).click()
      await expect(again.getByRole('alert')).toHaveText('That code is wrong or has expired.')
      const later = relay.calls.slice(afterForget)
      expect(later.length).toBeGreaterThan(0)
      expect(later.every((call) => call.token === undefined)).toBe(true)
    } finally { await relay.close() }
  })

  test('a direct source plays while the relay is asleep', async ({ page }, testInfo) => {
    test.skip(!projects.includes(testInfo.project.name), 'Runs once per engine')
    const relay = await startRelay()
    try {
      relay.setSleeping(true)
      await stubCatalogs(page)
      await goHome(page)
      const sources = await openSources(page)
      await directRow(sources).click()
      await playing(page, /media\.example\.test\/dusk\.mp4$/)
      expect(relay.streams.size).toBe(0)
      expect(relay.calls.filter((call) => call.path === '/engine/streams')).toEqual([])
    } finally { await relay.close() }
  })
})
