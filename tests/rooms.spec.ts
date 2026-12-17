import { movieUrl, serveMovie } from './videoFixture'
import { mkdir } from 'node:fs/promises'
import { connect } from 'node:net'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Locator, Page, TestInfo } from '@playwright/test'
import { shareJoinLink } from '../src/core/room/joinLinks'

const relay = 'wss://tandem.axolet.com/relay'
const localRelayPort = 8830

// The multi-window tests need the real room protocol, including reconnects. Run the
// relay's backend/server.mjs locally (`node server.mjs` in axoletlabs/tandem's backend/).
// A missing server must never fall back to production: those tests are skipped instead.
async function localRelayListening(): Promise<boolean> {
  return await new Promise((done) => {
    const socket = connect({ port: localRelayPort, host: '127.0.0.1' })
    socket.once('connect', () => { socket.destroy(); done(true) })
    socket.once('error', () => done(false))
  })
}
let relayListening: Promise<boolean> | undefined

async function useLocalRoom(page: Page) {
  test.skip(!(await (relayListening ??= localRelayListening())),
    `the Tandem relay is not listening on 127.0.0.1:${localRelayPort}`)
  // The init script is serialized into the page: it sees its argument only, nothing from this file.
  await page.addInitScript(({ remote, port }) => {
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(String(url) === remote ? `ws://127.0.0.1:${port}/relay` : url, protocols)
      }
    }
  }, { remote: relay, port: localRelayPort })
  await page.route(movieUrl, serveMovie)
}

function trackBrowser(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  return errors
}

async function shot(page: Page, info: TestInfo, file: string) {
  await page.evaluate(() => document.fonts.ready)
  const directory = resolve('captures', info.project.name)
  await mkdir(directory, { recursive: true })
  await page.screenshot({ path: resolve(directory, `${file}.png`), animations: 'disabled' })
}

interface VideoView {
  time: number
  paused: boolean
  seeking: boolean
  ready: number
}

function roomPlayer(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Player', exact: true })
}

function videoState(surface: Locator): Promise<VideoView> {
  return surface.locator('video').evaluate((video: HTMLVideoElement) => ({
    time: video.currentTime,
    paused: video.paused,
    seeking: video.seeking,
    ready: video.readyState,
  }))
}

/** The chrome hides itself while the video plays; move the pointer to bring the controls back. */
async function revealPlayerControls(surface: Locator) {
  await surface.hover()
  await expect(surface.locator('.player-chrome.is-visible')).toHaveCount(1)
}

/** Guests start muted-blocked; the overlay is the one gesture Chrome will accept. */
async function waitForPlaying(surface: Locator, timeout = 30_000) {
  const start = surface.getByRole('button', { name: 'Start viewing' })
  const play = surface.getByRole('button', { name: 'Play', exact: true })
  await expect.poll(async () => {
    const view = await videoState(surface)
    if (view.paused) {
      if (await start.isVisible()) await start.click()
      else if (await play.isVisible()) await play.click()
    }
    const next = await videoState(surface)
    return !next.paused && next.ready >= 2 && next.time > .25
  }, { timeout }).toBe(true)
}

/** A paused guest only re-seeks past the player's 2s pause tolerance; anything under is by design. */
async function expectPausedAt(surface: Locator, seconds: number, tolerance = 2.1) {
  await expect.poll(async () => {
    const view = await videoState(surface)
    return view.paused && !view.seeking && view.ready >= 2 && Math.abs(view.time - seconds) < tolerance
  }, { timeout: 20_000 }).toBe(true)
}

function seekSlider(surface: Locator): Locator {
  return surface.getByRole('slider', { name: 'Seek' })
}

/** The slider value comes from room state, so waiting on it keeps React ahead of the next click. */
async function waitForSeekValue(surface: Locator, seconds: number, tolerance = .75) {
  const slider = seekSlider(surface)
  await expect.poll(async () => Number(await slider.inputValue()), { timeout: 15_000 })
    .toBeGreaterThan(seconds - tolerance)
  await expect.poll(async () => Number(await slider.inputValue())).toBeLessThan(seconds + tolerance)
}

async function pauseHost(surface: Locator) {
  await revealPlayerControls(surface)
  await surface.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect.poll(async () => (await videoState(surface)).paused).toBe(true)
}

async function resumeHost(surface: Locator) {
  await revealPlayerControls(surface)
  await surface.getByRole('button', { name: 'Play', exact: true }).click()
  await waitForPlaying(surface)
}

/** Home, then the host's own +10 control, checking the room's position between clicks. */
async function seekHost(surface: Locator, forwards: number) {
  await seekSlider(surface).press('Home')
  await waitForSeekValue(surface, 0)
  for (let index = 1; index <= forwards; index += 1) {
    await revealPlayerControls(surface)
    await surface.getByRole('button', { name: 'Forward 10 seconds' }).click()
    await waitForSeekValue(surface, index * 10)
    await expect.poll(async () => {
      const view = await videoState(surface)
      return view.paused && !view.seeking && Math.abs(view.time - index * 10) < .75
    }).toBe(true)
  }
}

/** Numeric drift: guest clock minus host clock, only from media that is actually playing. */
async function collectDrift(surfaces: Locator[], samples: number): Promise<number[]> {
  const values: number[] = []
  for (let attempt = 0; values.length < samples && attempt < samples * 6; attempt += 1) {
    await surfaces[0].page().waitForTimeout(400)
    const views = await Promise.all(surfaces.map((surface) => videoState(surface)))
    if (views.every((view) => !view.paused && view.ready >= 2)) {
      for (const view of views.slice(1)) values.push(Math.abs(view.time - views[0].time))
    }
  }
  return values
}

async function askHost(surface: Locator, label: 'Ask the host to pause' | 'Ask the host to play') {
  await revealPlayerControls(surface)
  await surface.getByRole('button', { name: label, exact: true }).click()
}

async function answerRequest(host: Page, hostPlayer: Locator, guest: string, ask: string) {
  const panel = host.getByRole('dialog', { name: 'Watch together' })
  if (!(await panel.isVisible())) {
    await revealPlayerControls(hostPlayer)
    await hostPlayer.getByRole('button', { name: 'Watch together' }).click()
  }
  const requests = panel.getByRole('list', { name: 'Guest requests' })
  await expect(requests).toContainText(guest)
  await expect(requests).toContainText(ask)
  await requests.getByRole('button', { name: 'Accept', exact: true }).click()
}

test('Together handles an invalid link and a room the relay cannot find', async ({ page }, info) => {
  const errors = trackBrowser(page)
  await page.routeWebSocket(relay, (socket) => {
    socket.onMessage(() => socket.send(JSON.stringify({ t: 'err', reason: 'not-found', msg: "That room isn’t active right now." })))
  })
  await page.goto('/#together')
  await expect(page.getByRole('heading', { name: 'Together' })).toBeVisible()
  await shot(page, info, 'together-lobby')
  await page.getByLabel('Room code or link').fill('bad-code')
  await page.getByRole('button', { name: 'Join room', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Enter a six-character room code')
  await shot(page, info, 'together-invalid-link')
  await page.getByLabel('Room code or link').fill('BAD123')
  await page.getByRole('button', { name: 'Join room', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Could not join the room')
  await shot(page, info, 'together-room-error')
  expect(errors).toEqual([])
})

test('a LAN host shares its HTTP stream address and releases it on exit', async ({ page }, info) => {
  const errors = trackBrowser(page)
  const media = new URL('/room-test.mp4', String(info.project.use.baseURL)).href
  const shared = 'http://192.168.1.12:11473/stream/lan-fixture'
  await page.route('**/_addons/**', (route) => route.fulfill({ json: { metas: [] } }))
  await page.route(media, serveMovie)
  await page.route((url) => url.pathname === '/src/main.tsx', async (route) => {
    const response = await route.fetch()
    const fixture = `
      import { native as lanFixture } from '/src/native/index.ts';
      lanFixture.supportsLanRooms = true;
      lanFixture.lanMedia = {
        async open(url, host) {
          sessionStorage.setItem('test.lanMedia', JSON.stringify({ url, host }));
          return { id: 'media', url: ${JSON.stringify(shared)} };
        },
        async close(id) { sessionStorage.setItem('test.lanMediaClosed', id); },
      };
      lanFixture.room.hostLan = async (port, onPeer) => {
        function join(event) {
          onPeer({
            send(text) {
              const frame = JSON.parse(text);
              if (frame.t === 'state' && frame.streamUrl) sessionStorage.setItem('test.lanStreamUrl', frame.streamUrl);
              return true;
            },
            close() {},
          }, (handlers) => handlers.message(JSON.stringify({ t: 'join', name: 'LAN guest', code: event.detail })));
        }
        window.addEventListener('tandem-test-lan-join', join);
        return { port, address: '192.168.1.12', close() { window.removeEventListener('tandem-test-lan-join', join); } };
      };
    `
    await route.fulfill({ response, body: fixture + await response.text() })
  })

  await page.goto('/#together')
  await page.getByLabel('Connection', { exact: true }).selectOption('lan')
  await page.getByRole('button', { name: 'Start room', exact: true }).click()
  const code = page.getByLabel('Room code', { exact: true })
  await expect(code).toHaveText(/^[A-Z0-9]{6}$/u)
  await page.evaluate((code) => window.dispatchEvent(new CustomEvent('tandem-test-lan-join', { detail: code })), await code.innerText())
  await expect(page.getByText('LAN guest', { exact: true })).toBeVisible()

  const stream = page.getByLabel('Direct stream URL')
  await stream.fill('http://media.example/playlist.m3u8')
  await page.getByRole('button', { name: 'Open stream' }).click()
  await expect(page.getByRole('alert')).toHaveText('Use an HTTPS URL to share an HLS playlist.')
  await shot(page, info, 'together-lan-hls-error')
  await stream.fill(media)
  await page.getByRole('button', { name: 'Open stream' }).click()
  await expect(page.locator('video')).toHaveAttribute('src', media)
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('test.lanStreamUrl'))).toBe(shared)
  expect(await page.evaluate(() => sessionStorage.getItem('test.lanMedia')))
    .toBe(JSON.stringify({ url: media, host: '192.168.1.12' }))
  await shot(page, info, 'together-lan-player')
  await page.getByRole('dialog', { name: 'Player', exact: true }).getByRole('button', { name: 'Back', exact: true }).click()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('test.lanMediaClosed'))).toBe('media')
  await page.getByRole('button', { name: 'Leave room' }).click()
  expect(errors).toEqual([])
})

test('two Chrome windows share a direct screening through the local relay', async ({ browser, page: host }, info) => {
  test.setTimeout(110_000)
  const errors = trackBrowser(host)
  const guestContext = await browser.newContext({ viewport: host.viewportSize() ?? undefined, baseURL: info.project.use.baseURL })
  try {
    const guest = await guestContext.newPage()
    await Promise.all([host, guest].map(useLocalRoom))
    const guestErrors = trackBrowser(guest)
    await host.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await host.goto('/#together')
    await host.getByLabel('Your name').fill('Tandem Host')
    await host.getByRole('button', { name: 'Start room', exact: true }).click()
    const code = host.getByLabel('Room code', { exact: true })
    await expect(code).toHaveText(/^[A-Z0-9]{6}$/u)
    const link = shareJoinLink({ code: await code.innerText(), port: 8987 })

    await host.getByRole('button', { name: 'Copy link' }).click()
    await expect(host.getByRole('button', { name: 'Copied' })).toBeVisible()
    await expect.poll(() => host.evaluate(() => navigator.clipboard.readText())).toBe(link)
    await host.getByRole('button', { name: 'Show QR' }).click()
    await expect(host.getByRole('dialog')).toBeVisible()
    await expect.poll(() => host.getByRole('dialog').evaluate((dialog) => dialog.getBoundingClientRect().width))
      .toBeLessThanOrEqual(300)
    await expect(host.getByRole('img', { name: 'Room invite QR code' })).toBeVisible()
    await expect.poll(() => host.locator('.room-qr canvas').evaluate((canvas: HTMLCanvasElement) =>
      canvas.getContext('2d')?.getImageData(110, 110, 1, 1).data[3] ?? 0)).toBe(255)
    await shot(host, info, 'together-qr')
    await host.getByRole('button', { name: 'Close QR' }).click()

    await guest.goto('/#together')
    await guest.getByLabel('Your name').fill('Tandem Guest')
    await guest.getByLabel('Room code or link').fill(link)
    await guest.getByRole('button', { name: 'Join room', exact: true }).click()

    await expect(guest.getByText('Tandem Host', { exact: true })).toBeVisible()
    await expect(host.getByText('Tandem Guest', { exact: true })).toBeVisible()
    await expect(guest.getByLabel('Room code', { exact: true })).toHaveCount(0)
    await expect(guest.getByRole('button', { name: /Copy link|Show QR/ })).toHaveCount(0)
    await shot(host, info, 'together-host')
    await shot(guest, info, 'together-guest')
    await guest.evaluate(() => { window.location.hash = '#detail/movie/tt0816692' })
    await expect(guest.getByRole('heading', { name: 'Interstellar' })).toBeVisible()
    await expect(guest.getByRole('button', { name: 'Ask host to play' })).toBeVisible()
    await expect(guest.getByRole('button', { name: 'Play', exact: true })).toHaveCount(0)
    await expect.poll(() => guest.locator('.detail-art img').evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(1)
    await shot(guest, info, 'detail-guest')
    await guest.getByRole('link', { name: 'Together' }).click()

    await host.getByLabel('Direct stream URL').fill('http://invalid.example/stream.mp4')
    await host.getByRole('button', { name: 'Open stream' }).click()
    await expect(host.getByRole('alert')).toContainText('Enter a valid HTTPS stream URL')
    await shot(host, info, 'together-stream-error')

    await host.getByLabel('Direct stream URL').fill(movieUrl)
    await host.getByRole('button', { name: 'Open stream' }).click()
    const hostVideo = host.locator('video')
    const guestVideo = guest.locator('video')
    const hostPlayer = host.getByRole('dialog', { name: 'Player', exact: true })
    const guestPlayer = guest.getByRole('dialog', { name: 'Player', exact: true })
    await expect(hostVideo).toHaveAttribute('src', movieUrl)
    await expect(guestVideo).toHaveAttribute('src', movieUrl, { timeout: 25_000 })
    const play = hostPlayer.getByRole('button', { name: 'Play', exact: true })
    if (await play.isVisible()) await play.click()
    const startViewing = guest.getByRole('button', { name: 'Start viewing' })
    await expect.poll(async () => {
      if (await startViewing.isVisible()) await startViewing.click()
      return guestVideo.evaluate((video: HTMLVideoElement) => video.currentTime > .25 && !video.paused)
    }, { timeout: 20_000 }).toBe(true)

    await hostPlayer.press('Space')
    await expect.poll(() => hostVideo.evaluate((video: HTMLVideoElement) => video.paused)).toBe(true)
    await hostPlayer.getByRole('slider', { name: 'Seek' }).press('Home')
    await hostPlayer.getByRole('button', { name: 'Forward 10 seconds' }).click()
    await expect.poll(() => guestVideo.evaluate((video: HTMLVideoElement) =>
      video.paused && !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - 10) < .75),
    { timeout: 20_000 }).toBe(true)
    await expect(guest.getByRole('button', { name: 'Sources' })).toHaveCount(0)
    await expect(guestVideo).not.toHaveAttribute('controls', '')
    await shot(host, info, 'together-screening-host')
    await shot(guest, info, 'together-screening-guest')

    await guestPlayer.getByRole('button', { name: 'Watch together' }).click()
    const guestPanel = guest.getByRole('dialog', { name: 'Watch together' })
    await expect(guestPanel.getByText('In sync with the host')).toBeVisible()
    await expect(guestPanel.getByText('Room code', { exact: true })).toHaveCount(0)
    await shot(guest, info, 'player-together-guest')
    await guestPanel.getByRole('button', { name: 'Close', exact: true }).click()
    await guestPlayer.getByRole('button', { name: 'Ask the host to play' }).click()
    await hostPlayer.getByRole('button', { name: 'Watch together' }).click()
    const hostPanel = host.getByRole('dialog', { name: 'Watch together' })
    await expect(hostPanel.getByRole('list', { name: 'Guest requests' })).toContainText('asked to play')
    await shot(host, info, 'player-together-host')
    await hostPanel.getByRole('button', { name: 'Accept', exact: true }).click()
    await expect(guestPlayer.getByText('The host accepted your request.', { exact: true })).toBeVisible()
    await expect.poll(() => guestVideo.evaluate((video: HTMLVideoElement) => !video.paused)).toBe(true)

    await hostPanel.getByRole('button', { name: 'Open room' }).click()
    await host.getByRole('button', { name: 'Leave room' }).click()
    await expect(host.getByRole('button', { name: 'Start room', exact: true })).toBeVisible()
    await expect(guest.getByRole('heading', { name: 'Room ended' })).toBeVisible()
    await expect(guest.getByRole('button', { name: 'Join room', exact: true })).toBeVisible()
    await shot(guest, info, 'together-room-ended')
    expect(errors).toEqual([])
    expect(guestErrors).toEqual([])
  } finally {
    await guestContext.close()
  }
})

test('two relay guests keep one screening through pauses, seeks, requests and a dropped network until the host ends it',
  async ({ browser, page: host }, info) => {
    test.setTimeout(240_000)
    const errors = trackBrowser(host)
    const contextOptions = { viewport: host.viewportSize() ?? undefined, baseURL: info.project.use.baseURL }
    const guestAContext = await browser.newContext(contextOptions)
    const guestBContext = await browser.newContext(contextOptions)
    try {
      const guestA = await guestAContext.newPage()
      const guestB = await guestBContext.newPage()
      await Promise.all([host, guestA, guestB].map(useLocalRoom))
      const guestAErrors = trackBrowser(guestA)
      const guestBErrors = trackBrowser(guestB)

      await host.goto('/#together')
      await host.getByLabel('Your name').fill('Tandem Host')
      await host.getByRole('button', { name: 'Start room', exact: true }).click()
      const codeLabel = host.getByLabel('Room code', { exact: true })
      await expect(codeLabel).toHaveText(/^[A-Z0-9]{6}$/u)
      const code = await codeLabel.innerText()
      const link = shareJoinLink({ code, port: 8987 })

      // Guest one arrives on the invite link; guest two types only the six-character code.
      await guestA.goto('/#together')
      await guestA.getByLabel('Your name').fill('Tandem Guest A')
      await guestA.getByLabel('Room code or link').fill(link)
      await guestA.getByRole('button', { name: 'Join room', exact: true }).click()
      await expect(guestA.getByText('Tandem Host', { exact: true })).toBeVisible()
      await expect(host.getByText('Tandem Guest A', { exact: true })).toBeVisible()

      await guestB.goto('/#together')
      await guestB.getByLabel('Your name').fill('Tandem Guest B')
      await guestB.getByLabel('Room code or link').fill(code)
      await guestB.getByRole('button', { name: 'Join room', exact: true }).click()
      await expect(guestB.getByText('Tandem Host', { exact: true })).toBeVisible()
      await expect(host.getByText('Tandem Guest B', { exact: true })).toBeVisible()
      for (const page of [host, guestA, guestB]) {
        await expect(page.getByRole('heading', { name: 'People (3)' })).toBeVisible()
      }
      await expect(guestB.getByText('Online room', { exact: true })).toBeVisible()
      await expect(guestB.getByLabel('Room code', { exact: true })).toHaveCount(0)
      await shot(host, info, 'together-relay-two-guests')
      await shot(guestB, info, 'together-relay-code-join')

      await host.getByLabel('Direct stream URL').fill(movieUrl)
      await host.getByRole('button', { name: 'Open stream' }).click()
      const hostPlayer = roomPlayer(host)
      await expect(hostPlayer.locator('video')).toHaveAttribute('src', movieUrl)
      await waitForPlaying(hostPlayer)

      const guestAPlayer = roomPlayer(guestA)
      const guestBPlayer = roomPlayer(guestB)
      await expect(guestAPlayer.locator('video')).toHaveAttribute('src', movieUrl, { timeout: 30_000 })
      await expect(guestBPlayer.locator('video')).toHaveAttribute('src', movieUrl, { timeout: 30_000 })
      await waitForPlaying(guestAPlayer)
      await waitForPlaying(guestBPlayer)

      // Guests control the host only through asks: no seek bar, no skip buttons of their own.
      await expect(seekSlider(guestAPlayer)).toBeDisabled()
      await expect(guestAPlayer.getByRole('button', { name: 'Forward 10 seconds' })).toHaveCount(0)

      const surfaces = [hostPlayer, guestAPlayer, guestBPlayer]
      await expect.poll(async () => {
        const views = await Promise.all(surfaces.map((surface) => videoState(surface)))
        return views.every((view) => !view.paused && view.ready >= 2)
          && views.slice(1).every((view) => Math.abs(view.time - views[0].time) < 2)
      }, { timeout: 20_000 }).toBe(true)
      const firstDrift = await collectDrift(surfaces, 4)
      expect(firstDrift.length).toBeGreaterThanOrEqual(4)
      expect(Math.max(...firstDrift)).toBeLessThan(2)
      info.annotations.push({ type: 'drift', description: `two guests, playing: ${firstDrift.map((value) => value.toFixed(2)).join(', ')}s` })
      await shot(host, info, 'together-relay-three-playing')

      // One guest loses the network. The relay keeps the row as reconnecting and reattaches on
      // the same name, exactly like the Android client.
      await guestBContext.setOffline(true)
      const guestBPill = guestB.locator('.together-room-status .together-pill')
      await expect(guestBPill).toHaveText('Reconnecting…', { timeout: 25_000 })
      const guestBRow = host.locator('.room-members li', { hasText: 'Tandem Guest B' })
      await expect(guestBRow.locator('.together-member-status')).toHaveText('Reconnecting…', { timeout: 25_000 })
      await guestB.waitForTimeout(2_000)
      await shot(host, info, 'together-relay-guest-away')

      await guestBContext.setOffline(false)
      await expect(guestBPill).toHaveText('Connected', { timeout: 30_000 })
      await expect(guestBRow.locator('.together-member-status')).toHaveText('Guest', { timeout: 30_000 })
      await waitForPlaying(guestBPlayer)

      // A guest that came back a few seconds behind uses the panel's own Catch up, then reads
      // the same in-sync verdict the product shows (within two seconds of the host clock).
      await revealPlayerControls(guestBPlayer)
      await guestBPlayer.getByRole('button', { name: 'Watch together' }).click()
      const guestBPanel = guestB.getByRole('dialog', { name: 'Watch together' })
      await guestBPanel.getByRole('button', { name: 'Catch up' }).click()
      await expect(guestBPanel.getByText('In sync with the host')).toBeVisible({ timeout: 20_000 })
      await guestBPanel.getByRole('button', { name: 'Close', exact: true }).click()
      const rejoinDrift = await collectDrift([hostPlayer, guestBPlayer], 3)
      expect(rejoinDrift.length).toBeGreaterThanOrEqual(3)
      expect(Math.max(...rejoinDrift)).toBeLessThan(2)
      info.annotations.push({ type: 'drift', description: `after rejoin: ${rejoinDrift.map((value) => value.toFixed(2)).join(', ')}s` })
      await shot(guestB, info, 'together-relay-guest-back')

      // Host pause and seek, twice: both guests move to the host's paused frame each time.
      await pauseHost(hostPlayer)
      await seekHost(hostPlayer, 2)
      await expectPausedAt(guestAPlayer, 20)
      await expectPausedAt(guestBPlayer, 20)
      // Guest keyboard shortcuts must respect the same restriction as the slider.
      await guestAPlayer.press('ArrowLeft')
      await guestBPlayer.press('ArrowRight')
      await expectPausedAt(guestAPlayer, 20)
      await expectPausedAt(guestBPlayer, 20)
      await expectPausedAt(hostPlayer, 20)
      await shot(host, info, 'together-relay-paused-at-twenty')
      await resumeHost(hostPlayer)
      await waitForPlaying(guestAPlayer)
      await waitForPlaying(guestBPlayer)

      await pauseHost(hostPlayer)
      await seekHost(hostPlayer, 1)
      await expectPausedAt(guestAPlayer, 10)
      await expectPausedAt(guestBPlayer, 10)
      await shot(host, info, 'together-relay-paused-at-ten')
      await resumeHost(hostPlayer)
      await waitForPlaying(guestAPlayer)
      await waitForPlaying(guestBPlayer)

      // Guest controls are requests, answered by the host, never direct guest seeks.
      await expect(guestAPlayer.getByRole('button', { name: 'Ask the host to pause' })).toBeVisible({ timeout: 15_000 })
      await askHost(guestAPlayer, 'Ask the host to pause')
      await answerRequest(host, hostPlayer, 'Tandem Guest A', 'asked to pause')
      await expect(guestAPlayer.getByText('The host accepted your request.', { exact: true })).toBeVisible()
      await expect.poll(async () => (await videoState(hostPlayer)).paused).toBe(true)
      await expect.poll(async () => (await videoState(guestAPlayer)).paused).toBe(true)
      await expect.poll(async () => (await videoState(guestBPlayer)).paused).toBe(true)
      await shot(guestA, info, 'together-relay-guest-pause-request')

      await expect(guestBPlayer.getByRole('button', { name: 'Ask the host to play' })).toBeVisible({ timeout: 15_000 })
      await askHost(guestBPlayer, 'Ask the host to play')
      await answerRequest(host, hostPlayer, 'Tandem Guest B', 'asked to play')
      await expect(guestBPlayer.getByText('The host accepted your request.', { exact: true })).toBeVisible()
      await host.getByRole('dialog', { name: 'Watch together' }).getByRole('button', { name: 'Close', exact: true }).click()
      await waitForPlaying(hostPlayer)
      await waitForPlaying(guestAPlayer)
      await waitForPlaying(guestBPlayer)

      // The host leaves from the room itself; both guests end, never hang on a frozen frame.
      await revealPlayerControls(hostPlayer)
      await hostPlayer.getByRole('button', { name: 'Watch together' }).click()
      const hostPanel = host.getByRole('dialog', { name: 'Watch together' })
      await hostPanel.getByRole('button', { name: 'Open room' }).click()
      await host.getByRole('button', { name: 'Leave room' }).click()
      await expect(guestA.getByRole('heading', { name: 'Room ended' })).toBeVisible()
      await expect(guestB.getByRole('heading', { name: 'Room ended' })).toBeVisible()
      await expect(host.getByRole('button', { name: 'Start room', exact: true })).toBeVisible()
      await expect(guestA.getByRole('button', { name: 'Join room', exact: true })).toBeVisible()
      await expect(guestB.getByRole('button', { name: 'Join room', exact: true })).toBeVisible()
      await expect(guestAPlayer).toHaveCount(0)
      await expect(guestBPlayer).toHaveCount(0)
      await shot(guestA, info, 'together-relay-room-ended-a')
      await shot(guestB, info, 'together-relay-room-ended-b')

      expect(errors).toEqual([])
      expect(guestAErrors).toEqual([])
      expect(guestBErrors).toEqual([])
    } finally {
      await Promise.all([guestAContext.close(), guestBContext.close()])
    }
  })
