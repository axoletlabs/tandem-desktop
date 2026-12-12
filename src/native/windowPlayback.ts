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

  function enqueue(change: () => Promise<void>) {
    const updated = transition.then(change)
    transition = updated.catch(() => undefined)
    return updated
  }

  async function fullscreen(enabled: boolean) {
    const window = getCurrentWindow()
    await window.setFullscreen(enabled)
    try {
      await window.setAlwaysOnTop(enabled || previous !== undefined)
    } catch (error) {
      await window.setFullscreen(!enabled)
      throw error
    }
  }

  async function restore() {
    const saved = previous
    if (!saved) return
    const window = getCurrentWindow()
    await window.setAlwaysOnTop(false)
    await window.setSize(saved.size)
    await window.setPosition(saved.position)
    await window.setMinSize(new LogicalSize(960, 600))
    if (saved.maximized) await window.maximize()
    if (saved.fullscreen) await fullscreen(true)
    previous = undefined
  }

  async function shrink() {
    if (previous) return
    const window = getCurrentWindow()
    const wasFullscreen = await window.isFullscreen()
    if (wasFullscreen) await window.setFullscreen(false)
    try {
      const [size, position, maximized] = await Promise.all([
        window.innerSize(), window.outerPosition(), window.isMaximized(),
      ])
      previous = { size, position, fullscreen: wasFullscreen, maximized }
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
      if (previous) await restore()
      else if (wasFullscreen) await fullscreen(true)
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
    setFullscreen: (_surface, enabled) => enqueue(() => fullscreen(enabled)),
    setPictureInPicture: (enabled) => enqueue(enabled ? shrink : restore),
  }
}
