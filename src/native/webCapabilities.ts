import type { Capabilities } from './types'

export interface WebKitVideoElement extends HTMLVideoElement {
  webkitSupportsFullscreen?: boolean
  webkitDisplayingFullscreen?: boolean
  webkitEnterFullscreen?: () => void
  webkitExitFullscreen?: () => void
  webkitSupportsPresentationMode?: (mode: 'inline' | 'fullscreen' | 'picture-in-picture') => boolean
  webkitPresentationMode?: 'inline' | 'fullscreen' | 'picture-in-picture'
  webkitSetPresentationMode?: (mode: 'inline' | 'fullscreen' | 'picture-in-picture') => void
  webkitShowPlaybackTargetPicker?: () => void
}

interface StandaloneNavigator extends Navigator {
  standalone?: boolean
}

export function isIosDevice(nav: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'> | undefined = typeof navigator !== 'undefined' ? navigator : undefined): boolean {
  if (!nav) return false
  const ua = nav.userAgent || ''
  if (/iPhone|iPad|iPod/i.test(ua)) return true
  return nav.platform === 'MacIntel' && nav.maxTouchPoints > 1
}

export function isIphoneDevice(nav: Pick<Navigator, 'userAgent'> | undefined = typeof navigator !== 'undefined' ? navigator : undefined): boolean {
  if (!nav) return false
  return /iPhone|iPod/i.test(nav.userAgent || '')
}

export function isStandaloneDisplayMode(
  win: Pick<Window, 'matchMedia'> | undefined = typeof window !== 'undefined' ? window : undefined,
  nav: StandaloneNavigator | undefined = typeof navigator !== 'undefined' ? navigator : undefined,
): boolean {
  if (nav?.standalone === true) return true
  try {
    return win?.matchMedia?.('(display-mode: standalone)').matches === true
  } catch {
    return false
  }
}

export function isIosSafariBrowser(
  nav: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'> | undefined = typeof navigator !== 'undefined' ? navigator : undefined,
): boolean {
  if (!nav || !isIosDevice(nav)) return false
  const ua = nav.userAgent || ''
  return /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i.test(ua)
}

export function canPlayNativeHls(video?: Pick<HTMLVideoElement, 'canPlayType'> | null): boolean {
  const probe = video ?? (typeof document !== 'undefined' ? document.createElement('video') : null)
  if (!probe || typeof probe.canPlayType !== 'function') return false
  return probe.canPlayType('application/vnd.apple.mpegurl') !== ''
    || probe.canPlayType('application/x-mpegURL') !== ''
}

export function isSafariWebKit(
  nav: Pick<Navigator, 'userAgent'> | undefined = typeof navigator !== 'undefined' ? navigator : undefined,
): boolean {
  if (!nav) return false
  const ua = nav.userAgent || ''
  return /AppleWebKit/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|FxiOS|Android/i.test(ua)
}

/**
 * Prefer native HLS on Safari/WebKit (keeps AirPlay and iOS system player stability)
 * and wherever MediaSource is absent; use hls.js on Chromium/Firefox for full track menus.
 */
export function preferNativeHls(
  video?: Pick<HTMLVideoElement, 'canPlayType'> | null,
  nav: Pick<Navigator, 'userAgent'> | undefined = typeof navigator !== 'undefined' ? navigator : undefined,
): boolean {
  if (!canPlayNativeHls(video)) return false
  if (isSafariWebKit(nav)) return true
  return typeof MediaSource === 'undefined'
}

export function supportsVideoPictureInPicture(video?: WebKitVideoElement | null): boolean {
  if (typeof document === 'undefined') return false
  // WebKit bug 303885: custom PiP calls fail inside iOS Home Screen web apps.
  if (isIosDevice() && isStandaloneDisplayMode()) return false
  const probe: WebKitVideoElement = video ?? document.createElement('video')
  if (typeof probe.webkitSetPresentationMode === 'function'
    && typeof probe.webkitSupportsPresentationMode === 'function') {
    try {
      return probe.webkitSupportsPresentationMode('picture-in-picture')
    } catch {
      return false
    }
  }
  return document.pictureInPictureEnabled === true
    && !probe.disablePictureInPicture
    && typeof probe.requestPictureInPicture === 'function'
}

export function detectWebCapabilities(options: { hostRooms?: boolean; telemetry?: boolean } = {}): Capabilities {
  const hasDom = typeof document !== 'undefined'
  const probe = hasDom ? document.createElement('video') as WebKitVideoElement : null
  const iphone = isIphoneDevice()
  const elementFullscreen = hasDom && !iphone && document.fullscreenEnabled === true
  const systemVideoFullscreen = Boolean(probe && typeof probe.webkitEnterFullscreen === 'function')
  const nativeHls = canPlayNativeHls(probe)
  const mse = hasDom && (
    typeof MediaSource !== 'undefined'
    || 'ManagedMediaSource' in window
  )
  const airPlay = Boolean(
    probe && (typeof probe.webkitShowPlaybackTargetPicker === 'function' || 'WebKitPlaybackTargetAvailabilityEvent' in window),
  )
  return {
    platform: 'web',
    torrents: false,
    lanRooms: false,
    hostRooms: options.hostRooms ?? false,
    mpv: false,
    desktopUpdater: false,
    telemetry: options.telemetry ?? false,
    elementFullscreen,
    systemVideoFullscreen,
    pictureInPicture: supportsVideoPictureInPicture(probe),
    airPlay,
    nativeHls,
    mse,
  }
}
