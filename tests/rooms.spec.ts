import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page, TestInfo } from '@playwright/test'
import { shareJoinLink } from '../src/core/room/joinLinks'

const relay = 'wss://tandem.axolet.com/relay'
const trailer = 'https://media.w3.org/2010/05/bunny/trailer.mp4'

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
  await page.route(media, async (route) => {
    const response = await route.fetch({ url: trailer })
    await route.fulfill({ contentType: 'video/mp4', body: await response.body() })
  })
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

test('two Chrome windows share a direct screening through the live relay', async ({ browser, page: host }, info) => {
  test.setTimeout(110_000)
  const errors = trackBrowser(host)
  const guestContext = await browser.newContext({ viewport: host.viewportSize() ?? undefined, baseURL: info.project.use.baseURL })
  try {
    const guest = await guestContext.newPage()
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

    await host.getByLabel('Direct stream URL').fill(trailer)
    await host.getByRole('button', { name: 'Open stream' }).click()
    const hostVideo = host.locator('video')
    const guestVideo = guest.locator('video')
    const hostPlayer = host.getByRole('dialog', { name: 'Player', exact: true })
    const guestPlayer = guest.getByRole('dialog', { name: 'Player', exact: true })
    await expect(hostVideo).toHaveAttribute('src', trailer)
    await expect(guestVideo).toHaveAttribute('src', trailer, { timeout: 25_000 })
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
