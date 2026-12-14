import type { TorrentEngine } from '../core/sources/torrentEngine'
import type { AccountCredentials } from '../core/stremio/accountStore'
import type { ExternalLinks, PlaybackWindow } from './types'
import { isIphoneDevice, supportsVideoPictureInPicture } from './webCapabilities'
import type { WebKitVideoElement } from './webCapabilities'

const authKeyStorageKey = 'tandem.stremio.auth-key'
export const torrentUnavailableMessage = 'Torrent sources need the desktop app.'

export const browserCredentials: AccountCredentials = {
  read() {
    return Promise.resolve().then(() => window.localStorage.getItem(authKeyStorageKey))
  },
  save(authKey) {
    return Promise.resolve().then(() => window.localStorage.setItem(authKeyStorageKey, authKey))
  },
  clear() {
    return Promise.resolve().then(() => window.localStorage.removeItem(authKeyStorageKey))
  },
}

export function validateExternalUrl(raw: string): URL {
  let url: URL | null = null
  try {
    url = new URL(raw)
  } catch {
    url = null
  }
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('This link is not a valid website address.')
  }
  return url
}

export const browserLinks: ExternalLinks = {
  open(raw) {
    try {
      window.open(validateExternalUrl(raw).href, '_blank', 'noopener,noreferrer')
      return Promise.resolve()
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('The link could not open.'))
    }
  },
}

export const browserTorrentEngine: TorrentEngine = {
  start: () => Promise.reject(new Error(torrentUnavailableMessage)),
  status: () => Promise.reject(new Error(torrentUnavailableMessage)),
  stop: () => Promise.resolve(),
}

function resolveVideo(surface: HTMLElement, explicit?: HTMLVideoElement | null): WebKitVideoElement | null {
  return explicit ?? surface.querySelector('video')
}

export function createBrowserPlaybackWindow(options: { enableWebPiP?: boolean } = {}): PlaybackWindow {
  const allowPiP = options.enableWebPiP === true && supportsVideoPictureInPicture()
  const hasElementFullscreen = typeof document !== 'undefined' && !isIphoneDevice() && document.fullscreenEnabled === true
  const probe: WebKitVideoElement | null = typeof document !== 'undefined' ? document.createElement('video') : null
  const hasSystemFullscreen = Boolean(probe && typeof probe.webkitEnterFullscreen === 'function')

  return {
    canPictureInPicture: allowPiP,
    canFullscreen: hasElementFullscreen || hasSystemFullscreen,
    async setFullscreen(surface, enabled, explicitVideo) {
      const video = resolveVideo(surface, explicitVideo)
      const useElement = !isIphoneDevice()
        && typeof document !== 'undefined'
        && document.fullscreenEnabled === true
        && typeof surface.requestFullscreen === 'function'

      if (useElement) {
        if (enabled && document.fullscreenElement !== surface) await surface.requestFullscreen()
        if (!enabled && document.fullscreenElement === surface) await document.exitFullscreen()
        return
      }
      if (video && typeof video.webkitEnterFullscreen === 'function') {
        if (enabled && !video.webkitDisplayingFullscreen) video.webkitEnterFullscreen()
        else if (!enabled && video.webkitDisplayingFullscreen && typeof video.webkitExitFullscreen === 'function') {
          video.webkitExitFullscreen()
        }
        return
      }
      throw new Error('Fullscreen is not supported in this browser.')
    },
    async setPictureInPicture(enabled, explicitVideo) {
      if (!options.enableWebPiP) return
      const video: WebKitVideoElement | null = explicitVideo ?? document.querySelector('.player-surface video')
      if (!video) return
      if (typeof video.webkitSetPresentationMode === 'function'
        && video.webkitSupportsPresentationMode?.('picture-in-picture')) {
        video.webkitSetPresentationMode(enabled ? 'picture-in-picture' : 'inline')
        return
      }
      if (enabled) {
        if (document.pictureInPictureElement !== video && typeof video.requestPictureInPicture === 'function') {
          await video.requestPictureInPicture()
        }
      } else if (document.pictureInPictureElement && typeof document.exitPictureInPicture === 'function') {
        await document.exitPictureInPicture()
      }
    },
  }
}

export const browserPlaybackWindow: PlaybackWindow = createBrowserPlaybackWindow({ enableWebPiP: false })
