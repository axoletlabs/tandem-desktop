import { version as appVersion } from '../../package.json' with { type: 'json' }
import { Telemetry } from '../core/telemetry'
import type { Device, TelemetryBatch } from '../core/telemetry'

export const WEB_TELEMETRY_ENDPOINT = 'https://tandem.axolet.com/telemetry/events'

interface NavigatorWithUAData extends Navigator {
  userAgentData?: {
    platform?: string
    mobile?: boolean
  }
}

/**
 * Coarse browser device facts built strictly from navigator and screen APIs.
 * Never queries WebGL/GPU info or any machine-identifying value.
 */
export function webDeviceFacts(
  nav: NavigatorWithUAData = navigator,
  scr: Pick<Screen, 'width' | 'height'> = screen,
  dpr = window.devicePixelRatio || 1,
): Device {
  const ua = nav.userAgent || ''
  let os = 'Web'
  const ios = ua.match(/OS (\d+)[._](\d+)/i)
  if (/iPhone|iPad|iPod/i.test(ua) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1)) {
    os = ios ? `iOS ${ios[1]}` : 'iOS'
  } else if (/Android/i.test(ua)) {
    const android = ua.match(/Android (\d+)/i)
    os = android ? `Android ${android[1]}` : 'Android'
  } else if (/Mac OS X|Macintosh/i.test(ua)) {
    os = 'macOS'
  } else if (/Windows/i.test(ua)) {
    os = 'Windows'
  } else if (/Linux/i.test(ua)) {
    os = 'Linux'
  } else if (nav.userAgentData?.platform) {
    os = nav.userAgentData.platform
  }

  let abi = 'browser'
  if (/Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua)) abi = 'webkit'
  else if (/Firefox/i.test(ua)) abi = 'gecko'
  else if (/Chrome|Chromium|Edg/i.test(ua)) abi = 'chromium'

  return {
    os,
    abi,
    w: Math.round(scr.width),
    h: Math.round(scr.height),
    dpi: Math.round(96 * dpr),
    l: (nav.language || 'en').split('-')[0],
  }
}

export async function sendWebTelemetryBatch(
  batch: TelemetryBatch,
  endpoint = WEB_TELEMETRY_ENDPOINT,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 12_000)
  try {
    const response = await fetcher(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(batch),
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal,
    })
    return response.ok
  } catch {
    return false
  } finally {
    window.clearTimeout(timer)
  }
}

export function createWebTelemetry(options: {
  endpoint?: string
  fetcher?: typeof fetch
  storage?: Storage
} = {}): Telemetry | undefined {
  try {
    const storage = options.storage ?? window.localStorage
    return new Telemetry({
      storage,
      version: appVersion,
      platform: 'web',
      device: () => Promise.resolve(webDeviceFacts()),
      send: (batch) => sendWebTelemetryBatch(batch, options.endpoint, options.fetcher),
    })
  } catch {
    return undefined
  }
}
