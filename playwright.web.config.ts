import { defineConfig } from '@playwright/test'

const port = Number(process.env.TANDEM_WEB_PORT ?? '4179')
const baseURL = process.env.TANDEM_WEB_URL ?? `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: './tests',
  testMatch: /web\.spec\.ts/,
  outputDir: 'test-results/web',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  webServer: process.env.TANDEM_WEB_URL ? undefined : {
    command: `TANDEM_PREVIEW_TEST_HOOKS=1 node scripts/serve-web-preview.mjs --port ${port}`,
    url: `${baseURL}/web/manifest.webmanifest`,
    reuseExistingServer: true,
    timeout: 15_000,
  },
  use: {
    baseURL,
    headless: true,
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    ignoreHTTPSErrors: true,
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'webkit-390x844',
      use: {
        browserName: 'webkit',
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
      },
    },
    {
      name: 'webkit-932x430',
      use: {
        browserName: 'webkit',
        viewport: { width: 932, height: 430 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
      },
    },
    {
      name: 'webkit-834x1112',
      use: {
        browserName: 'webkit',
        viewport: { width: 834, height: 1112 },
        deviceScaleFactor: 2,
        hasTouch: true,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
      },
    },
    {
      name: 'chromium-390x844',
      use: {
        browserName: 'chromium',
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'chromium-1440x900',
      use: {
        browserName: 'chromium',
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
})
