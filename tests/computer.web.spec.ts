import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'
import { startComputer } from './computerFixture'
import type { ComputerCall, FakeComputer } from './computerFixture'
import { movieUrl, serveMovie } from './videoFixture'

/**
 * "Use my computer", the phone half. The desktop app serves this same bundle over plain HTTP
 * because an HTTPS page cannot play the computer's media (docs/web-app.md). The fake computer in
 * `computerFixture.ts` serves the real desktop bundle from `dist/` the way the desktop server
 * does, so these tests open a page whose origin is the computer's own.
 */

const artOrigin = 'https://images.metahub.space'
const infoHash = '1111111111111111111111111111111111111111'
const offline = 'Your computer stopped responding. Check that Tandem is open on it.'
const unpaired = 'Pair this phone with your computer first. Open Settings, then Use my computer.'
/** The page a computer serves is a phone page; one run per engine is enough. */
const projects = ['webkit-390x844', 'chromium-390x844']

async function json(route: Route, body: unknown) {
  await route.fulfill({
    status: 200,
    contentType: 'application/json; charset=utf-8',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify(body),
  })
}

/** One movie with a direct source and a torrent source; nothing else is needed here. */
async function stubCatalogs(page: Page) {
  const movie = {
    id: 'tt90000001', type: 'movie', name: 'Solar Drift', releaseInfo: '2025', imdbRating: '7.9',
    poster: `${artOrigin}/poster/medium/tt90000001/img`,
    background: `${artOrigin}/background/medium/tt90000001/img`,
  }
  await page.route(movieUrl, serveMovie)
  await page.route(`${artOrigin}/**`, (route) => route.fulfill({
    status: 200, contentType: 'image/svg+xml', headers: { 'Access-Control-Allow-Origin': '*' },
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="15"><rect width="10" height="15" fill="#1d3557"/></svg>',
  }))
  await page.route('https://v3-cinemeta.strem.io/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname.includes('/catalog/')) return json(route, { metas: [movie] })
    if (pathname.includes('/meta/movie/')) {
      return json(route, { meta: { ...movie, runtime: '118 min', genres: ['Sci-Fi'], description: 'A deep-space tug crew tracks a quiet distress beacon.' } })
    }
    return json(route, { meta: null })
  })
  await page.route('https://torrentio.strem.fun/**', (route) => json(route, {
    streams: [
      {
        name: 'Debrid+ 1080p',
        title: 'Solar.Drift.2025.1080p.WEB-DL.x264.AAC.mp4\n1.8 GB\nDirect',
        url: movieUrl,
        behaviorHints: { cached: true, filename: 'Solar.Drift.2025.1080p.WEB-DL.mp4' },
      },
      {
        name: 'Torrentio 4K',
        title: 'Solar.Drift.2025.2160p.REMUX.mkv\n18.2 GB',
        infoHash,
        fileIdx: 0,
        sources: ['tracker:udp://tracker.example:1337/announce'],
      },
    ],
  }))
}

/** A same-document move, as a phone would make on a page it already has open. */
async function goHome(page: Page, computer: FakeComputer) {
  await page.goto(`${computer.url}#/`)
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

async function openComputerSettings(page: Page, computer: FakeComputer) {
  await page.goto(`${computer.url}#settings`)
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  await page.getByRole('button', { name: 'Use my computer' }).click()
  const pane = page.locator('#settings-panel-computer')
  await expect(pane).toBeVisible()
  return pane
}

const wrongCode = (code: string) => (code === '000000' ? '999999' : '000000')

async function pair(page: Page, computer: FakeComputer) {
  const pane = await openComputerSettings(page, computer)
  await expect(pane.getByRole('status')).toHaveText('Not paired')
  const code = pane.getByLabel('Pairing code')
  await code.fill(wrongCode(computer.code))
  await pane.getByRole('button', { name: 'Pair', exact: true }).click()
  await expect(pane.getByRole('alert')).toHaveText('That code is wrong or has expired.')
  await code.fill(computer.code)
  await pane.getByRole('button', { name: 'Pair', exact: true }).click()
  await expect(pane.getByRole('status')).toHaveText('Paired')
  await expect(pane).toContainText('DESKTOP-7')
  await expect(code).toHaveCount(0)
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

test.describe('Use my computer', () => {
  // Fixtures route cross-origin requests through the page; keep them out from a service worker.
  test.use({ serviceWorkers: 'block' })

  test('a page the computer serves pairs by code and plays a torrent through it', async ({ page }, testInfo) => {
    test.skip(!projects.includes(testInfo.project.name), 'Use my computer runs once per engine')
    const computer = await startComputer()
    try {
      await stubCatalogs(page)
      await goHome(page, computer)
      expect(computer.pages).toBe(1)

      // Not paired yet: the torrent row says how to pair; the direct row is untouched.
      let sources = await openSources(page)
      const torrentRow = sources.getByRole('button', { name: /Torrentio · Torrent/ })
      await expect(torrentRow).toHaveAttribute('aria-disabled', 'true')
      await expect(torrentRow).toContainText('Pair your computer')
      await expect(sources.getByRole('button', { name: /Debrid\+ · Direct stream/ })).not.toHaveAttribute('aria-disabled')
      await torrentRow.click({ force: true })
      await expect(sources.getByRole('alert')).toHaveText(unpaired)
      expect(computer.calls.map((call) => `${call.method} ${call.path}`)).toEqual(['GET /__tandem/status'])

      await pair(page, computer)
      const pairings = computer.calls.filter((call) => call.path === '/__tandem/pair')
      const sent = (call: ComputerCall) => call.body as { code?: string; name?: string } | undefined
      expect(pairings.map((call) => sent(call)?.code)).toEqual([wrongCode(computer.code), computer.code])
      // The phone names itself after its browser only: a model or platform word, never a host.
      for (const pairing of pairings) expect(sent(pairing)?.name).toMatch(/^(iPhone|Windows|Mac|Linux|Phone)$/)
      expect(computer.phones).toHaveLength(1)

      // A reload keeps the pairing, and the torrent row turns playable on its own.
      await goHome(page, computer)
      sources = await openSources(page)
      await expect(torrentRow).not.toHaveAttribute('aria-disabled', { timeout: 10_000 })
      await expect(torrentRow).not.toContainText('Pair your computer')
      await torrentRow.click()
      await playing(page, /\/__tandem\/streams\/[0-9a-f]{32}\/media$/)

      // The computer was asked, with the token, to start exactly this torrent.
      const started = [...computer.streams.values()]
      expect(started).toHaveLength(1)
      expect(started[0]).toMatchObject({ fileIdx: 0, filename: null })
      expect(started[0]?.magnet).toContain(`urn:btih:${infoHash}`)
      const start = computer.calls.find((call) => call.method === 'POST' && call.path === '/__tandem/streams')
      expect(start?.token).toBe(computer.phones[0])
      // Its status is read while the player is open, and the video bytes come from the computer.
      await expect.poll(() => [...computer.streams.values()][0]?.polls ?? 0).toBeGreaterThanOrEqual(2)
      await expect.poll(() => computer.media.bytes).toBeGreaterThan(100_000)
      expect(computer.media.requests).toBeGreaterThan(0)

      // Leaving the player ends the stream on the computer.
      await page.getByRole('dialog', { name: 'Player', exact: true }).getByRole('button', { name: 'Back', exact: true }).click()
      await expect.poll(() => computer.stopped.length).toBe(1)
      expect(computer.streams.size).toBe(0)
    } finally {
      await computer.close()
    }
  })

  test('a computer that stops answering is named, and direct sources still play', async ({ page }, testInfo) => {
    test.skip(!projects.includes(testInfo.project.name), 'Use my computer runs once per engine')
    const computer = await startComputer()
    try {
      await stubCatalogs(page)
      await goHome(page, computer)
      await pair(page, computer)
      computer.setSleeping(true)
      const before = computer.calls.length

      // The phone notices when it asks, and says so in one sentence.
      await goHome(page, computer)
      let sources = await openSources(page)
      const torrentRow = sources.getByRole('button', { name: /Torrentio · Torrent/ })
      await torrentRow.click()
      await expect(page.getByText(offline)).toBeVisible()
      // It tried the computer for the stream, then asked whether the computer was still there.
      // A browser may resend a request whose connection was cut before any answer, so runs of
      // the same call count once.
      const attempts = () => {
        const all = computer.calls.slice(before).map((call) => `${call.method} ${call.path}`)
        return all.filter((entry, index) => all[index - 1] !== entry).slice(0, 2)
      }
      await expect.poll(attempts).toEqual(['POST /__tandem/streams', 'GET /__tandem/status'])

      // From then on the sheet falls back without a tap.
      await page.getByRole('dialog', { name: 'Player', exact: true }).getByRole('button', { name: 'Back', exact: true }).click()
      await expect(page.getByRole('heading', { level: 1, name: 'Solar Drift' })).toBeVisible()
      await goHome(page, computer)
      sources = await openSources(page)
      await expect(torrentRow).toHaveAttribute('aria-disabled', 'true')
      await expect(torrentRow).toContainText('Computer not responding')
      await torrentRow.click({ force: true })
      await expect(sources.getByRole('alert')).toHaveText(offline)

      // Settings tells the same story, and asks again on request.
      const pane = await openComputerSettings(page, computer)
      await expect(pane.getByRole('status')).toHaveText('Not responding')
      computer.setSleeping(false)
      await pane.getByRole('button', { name: 'Try again' }).click()
      await expect(pane.getByRole('status')).toHaveText('Paired')

      // A direct source never needed the computer.
      await goHome(page, computer)
      sources = await openSources(page)
      await sources.getByRole('button', { name: /Debrid\+ · Direct stream/ }).click()
      await playing(page, /media\.example\.test\/dusk\.mp4$/)
      expect(computer.streams.size).toBe(0)
    } finally {
      await computer.close()
    }
  })

  test('the HTTPS site does not offer Use my computer', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'webkit-390x844', 'Checked once')
    await stubCatalogs(page)
    await page.goto('/web/#settings')
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Use my computer' })).toHaveCount(0)
    await expect(page.locator('#settings-panel-computer')).toHaveCount(0)
  })
})
