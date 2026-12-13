import { expect, test } from '@playwright/test'
import type { Page, TestInfo } from '@playwright/test'
import app from '../package.json' with { type: 'json' }
import type { TelemetryBatch } from '../src/core/telemetry'
import { movieUrl, serveMovie } from './videoFixture'

// Exercise the desktop adapters in Chrome. Only the Tauri command boundary is
// simulated. No installer is launched and test events never leave this page.
async function desktop(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  await page.route('**/_addons/**', (route) => {
    const path = new URL(route.request().url()).pathname
    const meta = { id: 'tt1000001', type: 'movie', name: 'Private title' }
    const json = path.includes('/stream/') ? { streams: [{ title: 'Local video', url: movieUrl }] }
      : path.includes('/meta/') ? { meta } : path.includes('/subtitles/') ? { subtitles: [] } : { metas: [] }
    return route.fulfill({ json })
  })
  await page.route(movieUrl, serveMovie)
  await page.route((url) => url.pathname === '/src/native/index.ts', async (route) => {
    const response = await route.fetch()
    const body = (await response.text()).split('//# sourceMappingURL')[0] + `
      import { desktopTelemetry } from '/src/native/telemetry.ts'
      import { desktopUpdates } from '/src/native/updates.ts'
      const batches = []
      const online = sessionStorage.online === 'yes'
      const version = '99.0.0'
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        async invoke(command, args) {
          if (command === 'telemetry_device') return { os: 'Windows 11', abi: 'x86_64', privateField: 'omit' }
          if (command === 'telemetry_send') {
            batches.push(JSON.parse(args.batch))
            sessionStorage.batches = JSON.stringify(batches)
            return online
          }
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
