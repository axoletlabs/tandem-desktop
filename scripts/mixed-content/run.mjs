#!/usr/bin/env node
// Mixed content spike, browser side.
//
//   node scripts/mixed-content/run.mjs <pageUrl> [label]
//
// Loads the spike page in WebKit at iPhone size and in Chromium (desktop and phone), waits for
// the media elements to settle, and prints one line per engine with what each probe did. The
// verdicts come from the engines themselves (console text, media error codes, probe results).
//
// Screenshots go to .tool-cache/mixed-content/<label>-<engine>.png, which is never committed.
import { mkdirSync } from 'node:fs'
import { chromium, webkit } from '@playwright/test'

const pageUrl = process.argv[2]
const label = process.argv[3] ?? 'run'
if (!pageUrl) {
  console.error('usage: node scripts/mixed-content/run.mjs <pageUrl> [label]')
  process.exit(2)
}

const projects = [
  ['webkit-iphone', webkit, {
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
  }],
  ['chromium-desktop', chromium, { viewport: { width: 1440, height: 900 } }],
  ['chromium-phone', chromium, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 }],
]

mkdirSync('.tool-cache/mixed-content', { recursive: true })
const summary = {}

for (const [name, engine, options] of projects) {
  const browser = await engine.launch()
  const context = await browser.newContext({ ...options, serviceWorkers: 'block' })
  const page = await context.newPage()
  const verdicts = []
  page.on('console', (message) => {
    if (/mixed|insecure|blocked|local. address space/i.test(message.text())) verdicts.push(message.text().trim().slice(0, 260))
  })
  await page.goto(pageUrl, { waitUntil: 'load' })
  await page.waitForTimeout(6000)
  const state = await page.evaluate(() => ({ origin: location.origin, videos: window.__videos(), probe: window.__probe }))
  const video = (id) => {
    const entry = state.videos.find((item) => item.id === id)
    return entry?.readyState >= 1 ? 'plays' : `blocked (MediaError ${entry?.errorCode})`
  }
  summary[name] = {
    page: state.origin,
    'http video': video('mp4'),
    'http hls': video('hls'),
    'http fetch': state.probe.fetch.startsWith('ok') ? 'allowed' : 'blocked',
    'http xhr': state.probe.xhr.startsWith('ok') ? 'allowed' : 'blocked',
    'ws:// socket': state.probe.websocket === 'open' ? 'allowed' : 'blocked',
    verdicts: [...new Set(verdicts)].slice(0, 3),
  }
  await page.screenshot({ path: `.tool-cache/mixed-content/${label}-${name}.png` })
  await browser.close()
}

for (const [name, row] of Object.entries(summary)) {
  console.log(`\n${name}  page ${row.page}`)
  for (const key of ['http video', 'http hls', 'http fetch', 'http xhr', 'ws:// socket']) {
    console.log(`  ${key.padEnd(12)} ${row[key]}`)
  }
  for (const verdict of row.verdicts) console.log(`  engine: ${verdict}`)
}
