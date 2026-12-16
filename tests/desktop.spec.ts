import { expect, test } from '@playwright/test'
import type { Page, TestInfo } from '@playwright/test'
import app from '../package.json' with { type: 'json' }
import type { TelemetryBatch } from '../src/core/telemetry'
import { movieUrl, serveMovie } from './videoFixture'

// Exercise the desktop adapters in Chrome. Only the Tauri command boundary is
// simulated. No installer is launched and test events never leave this page.
// `window.__mpv` scripts what the native player reports: `{ ready, frame, paused }`.
async function desktop(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  await page.route('**/_addons/**', (route) => {
    const path = new URL(route.request().url()).pathname
    const meta = {
      id: 'tt1000001', type: 'movie', name: 'Private title',
      poster: 'https://art.example.test/poster.svg', background: 'https://art.example.test/background.svg',
    }
    const json = path.includes('/stream/') ? { streams: [{ title: 'Local video', url: movieUrl }] }
      : path.includes('/meta/') ? { meta } : path.includes('/subtitles/') ? { subtitles: [] } : { metas: [] }
    return route.fulfill({ json })
  })
  await page.route('https://art.example.test/**', (route) => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="#31485f"/></svg>',
  }))
  await page.route(movieUrl, serveMovie)
  await page.route((url) => url.pathname === '/src/native/index.ts', async (route) => {
    const response = await route.fetch()
    const body = (await response.text()).split('//# sourceMappingURL')[0] + `
      import { desktopTelemetry } from '/src/native/telemetry.ts'
      import { desktopUpdates } from '/src/native/updates.ts'
      import { createMpvVideo } from '/src/native/mpvVideo.ts'
      const batches = []
      const online = sessionStorage.online === 'yes'
      const version = '99.0.0'
      window.__mpv = { ready: false, frame: false, paused: false }
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 1,
        async invoke(command, args) {
          if (command === 'telemetry_device') return { os: 'Windows 11', abi: 'x86_64', privateField: 'omit' }
          if (command === 'telemetry_send') {
            batches.push(JSON.parse(args.batch))
            sessionStorage.batches = JSON.stringify(batches)
            return online
          }
          if (command === 'mpv_available') return true
          if (command === 'mpv_load') sessionStorage.mpvLoad = JSON.stringify(args.request)
          if (command === 'mpv_state') {
            const mpv = window.__mpv
            return {
              ready: mpv.ready, frame: mpv.frame, ended: false,
              playing: mpv.ready && mpv.frame && !mpv.paused,
              buffering: mpv.ready && !mpv.frame && !mpv.paused,
              position: mpv.frame ? 1 : 0, duration: mpv.ready ? 33 : 0,
              buffered: [], volume: 1, muted: false, tracks: [], delayed: false,
            }
          }
          if (command.startsWith('mpv_')) return null
          if (command === 'update_prepare') {
            if (args.skip === version) return null
            sessionStorage.prepared = 'yes'
            args.progress.onmessage({ version, received: 3, total: 8, verifying: false })
            window.addEventListener('verifying', () => {
              args.progress.onmessage({ version, received: 8, total: 8, verifying: true })
            }, { once: true })
            return new Promise(resolve => window.addEventListener('verified', () => resolve(version), { once: true }))
          }
          if (command === 'update_discard') { sessionStorage.discarded = 'yes'; return }
          if (command === 'update_install') throw new Error('test launch failure')
          throw new Error(command)
        }
      }
      native.telemetry = desktopTelemetry()
      native.updater = desktopUpdates
      // Windows picks the embedded runtime. The adapter above was already built for
      // the browser by the time this runs, so its video controller is wired in here.
      if (/^Win/i.test(navigator.platform)) {
        native.video = async () => ({ controller: createMpvVideo(), embedded: true })
      }
    `
    await route.fulfill({ response, body })
  })
  return errors
}

async function batches(page: Page): Promise<TelemetryBatch[]> {
  return JSON.parse(await page.evaluate(() => sessionStorage.getItem('batches') ?? '[]')) as TelemetryBatch[]
}

async function shot(page: Page, info: TestInfo, state: string) {
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: `captures/${info.project.name}/desktop-${state}.png`, animations: 'disabled' })
}

test('offline desktop events survive restart and arrive with only the allowed device and movie fields', async ({ page }) => {
  const errors = await desktop(page)
  await page.goto('/#detail/movie/tt1000001')
  await expect.poll(async () => (await batches(page)).length).toBeGreaterThan(0)
  const [first] = await batches(page)
  expect(first).toMatchObject({ v: app.version, platform: 'desktop', events: [{ k: 'open' }] })
  expect(Object.keys(first.device).sort()).toEqual(['abi', 'dpi', 'h', 'l', 'os', 'w'])
  await page.evaluate(() => {
    sessionStorage.setItem('online', 'yes')
    sessionStorage.removeItem('prepared')
  })
  await page.reload()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('tandem.telemetry.queue'))).toBe('[]')
  const [replay] = await batches(page)
  expect(replay.install).toBe(first.install)
  expect(replay.events[0]).toEqual(first.events[0])
  expect(replay.events.map(event => event.k)).toEqual(['open', 'open'])
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(page.getByRole('button', { name: /Local video/ })).toBeVisible()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('prepared'))).toBe('yes')
  await page.getByRole('button', { name: /Local video/ }).click()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('discarded'))).toBe('yes')
  const video = page.locator('video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.duration)).toBeGreaterThan(20)
  await video.evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = v.duration - 19 })
  const events = async () => (await batches(page)).flatMap(batch => batch.events).slice(2)
  await expect.poll(events).toEqual([
    { k: 'play', at: expect.any(Number), t: 'movie' },
    { k: 'watched', at: expect.any(Number), t: 'movie' },
  ])
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Watched', exact: true })).toBeVisible()
  expect(await events()).toHaveLength(2)
  expect(errors).toEqual([])
})

test('desktop updates show byte progress, remember Later and recover from a failed restart', async ({ page }, testInfo) => {
  const errors = await desktop(page)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const updates = page.locator('[aria-controls="settings-panel-updates"]')
  const verify = () => page.evaluate(() => window.dispatchEvent(new Event('verified')))
  await page.goto('/#settings')
  await updates.click()
  await expect(page.getByText('37%')).toBeVisible()
  const progress = page.getByRole('progressbar', { name: 'Update download' })
  await expect(progress).toHaveJSProperty('position', 3 / 8)
  await expect(progress).toHaveCSS('height', '8px')
  await shot(page, testInfo, 'progress')
  await page.evaluate(() => window.dispatchEvent(new Event('verifying')))
  await expect(page.getByText('Verifying signature…')).toBeVisible()
  await expect(progress).toHaveCount(0)
  await expect(page.getByText('Restart to update')).toHaveCount(0)
  await verify()
  await expect(page.getByText('Restart to update')).toBeVisible()
  await shot(page, testInfo, 'ready')
  await click('Later')
  await expect(page.getByText(/Update postponed/)).toBeVisible()
  await page.reload()
  await updates.click()
  await expect(page.getByText(/Update postponed/)).toBeVisible()
  await click('Check for updates')
  await expect(page.getByText('37%')).toBeVisible()
  await verify()
  await click('Restart to update')
  await expect(page.getByText(/Your version is unchanged/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Download Tandem' })).toBeVisible()
  const note = page.locator('.update-note')
  expect(await note.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(17)
  expect(await note.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await shot(page, testInfo, 'error')
  await click('Check for updates')
  await expect(page.getByText('37%')).toBeVisible()
  expect(errors).toEqual([])
})

type MpvReport = { ready: boolean; frame: boolean; paused: boolean }

test('the native player holds the title art until its first frame and never reads as paused over a blank window', async ({ page }, testInfo) => {
  const errors = await desktop(page)
  // Windows picks the embedded runtime, and the native controller only
  // initialises inside Tauri. Both are declared after the app has booted.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32' })
  })
  await page.goto('/#detail/movie/tt1000001')
  await page.evaluate(() => { (window as unknown as { isTauri: boolean }).isTauri = true })
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.getByRole('button', { name: /Local video/ }).click()
  const player = page.getByRole('dialog', { name: 'Player', exact: true })
  const curtain = player.locator('.player-curtain')
  const pause = player.getByRole('button', { name: 'Pause', exact: true })
  const report = (next: MpvReport) => page.evaluate((state) => {
    (window as unknown as { __mpv: MpvReport }).__mpv = state
  }, next)

  await expect(curtain).toBeVisible()
  await expect(player.locator('.player-transport')).toHaveCount(0)
  await expect(player.getByRole('status')).toContainText('Opening video')

  // A paused start is ready but still has no picture. Its play control arrives
  // with the metadata, without a loading notice over a stream waiting for the reader.
  await report({ ready: true, frame: false, paused: true })
  await expect(player).toHaveClass(/player-surface--embedded/)
  await expect(player.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
  await expect(player.locator('.player-working')).toHaveCount(0)
  await expect(curtain).not.toHaveClass(/is-lifted/)

  // Metadata has landed and the stream is unpaused, but no frame exists yet.
  // This is the stretch that used to show a pause button over a blank window.
  await report({ ready: true, frame: false, paused: false })
  await expect(player.getByRole('status')).toContainText('Buffering')
  await expect(curtain).not.toHaveClass(/is-lifted/)
  await expect(player.locator('.player-transport')).toHaveCount(0)
  await expect(pause).toHaveCount(0)
  await shot(page, testInfo, 'mpv-opening')

  await report({ ready: true, frame: true, paused: false })
  await expect(curtain).toHaveClass(/is-lifted/)
  await expect(player.locator('.player-working')).toHaveCount(0)
  await expect(pause).toBeVisible()
  expect(JSON.parse(await page.evaluate(() => sessionStorage.getItem('mpvLoad') ?? 'null'))).toMatchObject({ url: movieUrl, autoplay: true })
  expect(errors).toEqual([])
})
