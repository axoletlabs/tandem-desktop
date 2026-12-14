import { useEffect, useState } from 'react'
import { isStandaloneDisplayMode } from '../../native/webCapabilities'
import { computeTandemLayout } from './tandemLayout'
import type { LayoutMode, TandemLayout } from './tandemLayout'

function readViewportSize(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 1280, height: 800 }
  return {
    width: window.innerWidth,
    height: window.innerHeight,
  }
}

export function useTandemLayout(mode: LayoutMode = 'auto'): TandemLayout {
  const [layout, setLayout] = useState<TandemLayout>(() => {
    const { width, height } = readViewportSize()
    return computeTandemLayout(width, height, mode)
  })

  useEffect(() => {
    if (typeof window === 'undefined') return

    const sync = () => {
      const { width, height } = readViewportSize()
      setLayout((prev) => {
        const next = computeTandemLayout(width, height, mode)
        if (
          prev.width === next.width
          && prev.height === next.height
          && prev.mode === next.mode
          && prev.shell === next.shell
          && prev.nav === next.nav
          && prev.short === next.short
          && prev.expanded === next.expanded
        ) {
          return prev
        }
        return next
      })
    }

    const syncVisualViewport = () => {
      const vvh = window.visualViewport?.height ?? window.innerHeight
      document.documentElement.style.setProperty('--vvh', `${Math.round(vvh)}px`)
    }

    const media600 = window.matchMedia('(min-width: 600px)')
    const media840 = window.matchMedia('(min-width: 840px)')

    sync()
    syncVisualViewport()

    window.addEventListener('resize', sync, { passive: true })
    window.addEventListener('orientationchange', sync, { passive: true })
    media600.addEventListener('change', sync)
    media840.addEventListener('change', sync)
    window.visualViewport?.addEventListener('resize', syncVisualViewport)

    return () => {
      window.removeEventListener('resize', sync)
      window.removeEventListener('orientationchange', sync)
      media600.removeEventListener('change', sync)
      media840.removeEventListener('change', sync)
      window.visualViewport?.removeEventListener('resize', syncVisualViewport)
    }
  }, [mode])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    root.dataset.shell = layout.shell
    root.dataset.nav = layout.nav
    root.dataset.expanded = String(layout.expanded)
    root.dataset.short = String(layout.short)
    root.dataset.twoPanes = String(layout.supportsTwoPanes)
    root.dataset.landscape = String(layout.landscape)
    root.dataset.standalone = String(isStandaloneDisplayMode())
    if (layout.railWidth > 0) {
      root.style.setProperty('--mobile-rail-width', `${layout.railWidth}px`)
    } else {
      root.style.removeProperty('--mobile-rail-width')
    }
  }, [layout])

  return layout
}
