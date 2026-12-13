import { defineConfig } from '@playwright/test'

/**
 * Screenshot and interaction suite for the Tandem desktop UI.
 *
 * The suite never starts a server: the lead runs `vite` bound to 127.0.0.1:1420 and stops it.
 * Both projects use the installed Google Chrome (`channel: 'chrome'`), never downloaded
 * Playwright browsers.
 */
const baseURL = process.env.TANDEM_URL ?? 'http://127.0.0.1:1420'

export default defineConfig({
  testDir: './tests',
  testMatch: /(?:screenshots|rooms|desktop)\.spec\.ts/,
  outputDir: 'test-results',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  // One Chrome at a time keeps captures and console-error assertions deterministic.
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
  ],
  use: {
    baseURL,
    channel: 'chrome',
    headless: true,
    viewport: { width: 1280, height: 800 },
    actionTimeout: 15_000,
    navigationTimeout: 45_000,
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: '1280x800', use: { viewport: { width: 1280, height: 800 } } },
    { name: '1440x900', use: { viewport: { width: 1440, height: 900 } } },
    { name: '1920x1080', use: { viewport: { width: 1920, height: 1080 } } },
  ],
})
