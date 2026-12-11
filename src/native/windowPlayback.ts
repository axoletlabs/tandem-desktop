import { currentMonitor, getCurrentWindow, LogicalSize, PhysicalPosition } from '@tauri-apps/api/window'
import type { PhysicalSize } from '@tauri-apps/api/window'

export interface PlaybackWindow {
  canPictureInPicture: boolean
  setFullscreen(surface: HTMLElement, enabled: boolean): Promise<void>
  setPictureInPicture(enabled: boolean): Promise<void>
  launchAtLogin?: {
    isEnabled: () => Promise<boolean>
    setEnabled: (enabled: boolean) => Promise<void>
  }
}

export const browserPlaybackWindow: PlaybackWindow = {
  canPictureInPicture: false,
  async setFullscreen(surface, enabled) {
    if (enabled && document.fullscreenElement !== surface) await surface.requestFullscreen()
    if (!enabled && document.fullscreenElement === surface) await document.exitFullscreen()
  },
  setPictureInPicture: () => Promise.resolve(),
}

interface WindowPosition {
  size: PhysicalSize
  position: PhysicalPosition
  fullscreen: boolean
  maximized: boolean
}

export function desktopPlaybackWindow(): PlaybackWindow {
  let previous: WindowPosition | undefined
  let transition = Promise.resolve()

  async function restore() {
    const saved = previous
    if (!saved) return
    const window = getCurrentWindow()
    await window.setAlwaysOnTop(false)
    await window.setSize(saved.size)
    await window.setPosition(saved.position)
    await window.setMinSize(new LogicalSize(960, 600))
    if (saved.maximized) await window.maximize()
    if (saved.fullscreen) await window.setFullscreen(true)
    previous = undefined
  }

  async function shrink() {
    if (previous) return
    const window = getCurrentWindow()
    const [size, position, fullscreen, maximized] = await Promise.all([
      window.innerSize(), window.outerPosition(), window.isFullscreen(), window.isMaximized(),
    ])
    previous = { size, position, fullscreen, maximized }
    try {
      if (fullscreen) await window.setFullscreen(false)
      if (maximized) await window.unmaximize()
      await window.setMinSize(new LogicalSize(320, 180))
      await window.setSize(new LogicalSize(424, 262))
      await window.setAlwaysOnTop(true)
      const monitor = await currentMonitor()
      if (monitor) {
        const { position: work, size: bounds } = monitor.workArea
        const outer = await window.outerSize()
        const distance = Math.round(20 * monitor.scaleFactor)
        await window.setPosition(new PhysicalPosition(
          Math.max(work.x, work.x + bounds.width - outer.width - distance),
          Math.max(work.y, work.y + bounds.height - outer.height - distance),
        ))
      }
    } catch (error) {
      await restore()
      throw error
    }
  }

  return {
    canPictureInPicture: true,
    launchAtLogin: {
      async isEnabled() {
        const { isEnabled } = await import('@tauri-apps/plugin-autostart')
        return isEnabled()
      },
      async setEnabled(enabled) {
        const { enable, disable } = await import('@tauri-apps/plugin-autostart')
        await (enabled ? enable() : disable())
      },
    },
    setFullscreen: (_surface, enabled) => getCurrentWindow().setFullscreen(enabled),
    setPictureInPicture(enabled) {
      const updated = transition.then(enabled ? shrink : restore)
      transition = updated.catch(() => undefined)
      return updated
    },
  }
}
