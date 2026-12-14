import { useEffect, useLayoutEffect, useState } from 'react'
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

function applyLayoutAttributes(layout: TandemLayout): void {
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
}

function syncVisualViewportVars(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const vv = window.visualViewport
  const height = vv?.height ?? window.innerHeight
  const offsetTop = vv?.offsetTop ?? 0
  const keyboardOffset = Math.max(0, Math.round(window.innerHeight - (height + offsetTop)))
  const root = document.documentElement
  root.style.setProperty('--vvh', `${Math.round(height)}px`)
  root.style.setProperty('--vv-bottom', `${keyboardOffset}px`)
}

export function useTandemLayout(mode: LayoutMode = 'auto'): TandemLayout {
  const [layout, setLayout] = useState<TandemLayout>(() => {
    const { width, height } = readViewportSize()
    const initial = computeTandemLayout(width, height, mode)
    // Apply before first paint so mobile viewports never flash desktop sidebar CSS (zero CLS).
    applyLayoutAttributes(initial)
    syncVisualViewportVars()
    return initial
  })

  useLayoutEffect(() => {
    applyLayoutAttributes(layout)
  }, [layout])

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

    const media600 = window.matchMedia('(min-width: 600px)')
    const media840 = window.matchMedia('(min-width: 840px)')

    sync()
    syncVisualViewportVars()

    window.addEventListener('resize', sync, { passive: true })
    window.addEventListener('orientationchange', sync, { passive: true })
    media600.addEventListener('change', sync)
    media840.addEventListener('change', sync)
    window.visualViewport?.addEventListener('resize', syncVisualViewportVars)
    window.visualViewport?.addEventListener('scroll', syncVisualViewportVars)

    return () => {
      window.removeEventListener('resize', sync)
      window.removeEventListener('orientationchange', sync)
      media600.removeEventListener('change', sync)
      media840.removeEventListener('change', sync)
      window.visualViewport?.removeEventListener('resize', syncVisualViewportVars)
      window.visualViewport?.removeEventListener('scroll', syncVisualViewportVars)
    }
  }, [mode])

  // Real drag-to-dismiss on mobile bottom sheets via the top grabber zone (matches AdaptiveSheet.kt 64dp threshold).
  useEffect(() => {
    if (typeof document === 'undefined' || layout.shell !== 'mobile' || layout.supportsTwoPanes) return
    let activeDialog: HTMLDialogElement | null = null
    let startY = 0
    let startTime = 0
    let deltaY = 0

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      const target = event.target instanceof Element ? event.target.closest<HTMLDialogElement>('dialog.sheet[open]:not(.room-qr)') : null
      if (!target) return
      const rect = target.getBoundingClientRect()
      if (event.clientY - rect.top > 44) return
      activeDialog = target
      startY = event.clientY
      startTime = performance.now()
      deltaY = 0
    }

    const onPointerMove = (event: PointerEvent) => {
      if (!activeDialog) return
      deltaY = Math.max(0, event.clientY - startY)
      if (deltaY > 4) {
        activeDialog.style.transform = `translateY(${deltaY}px)`
      }
    }

    const finishDrag = () => {
      if (!activeDialog) return
      const dialog = activeDialog
      activeDialog = null
      const elapsedSec = Math.max(0.016, (performance.now() - startTime) / 1000)
      const velocity = deltaY / elapsedSec
      dialog.style.transform = ''
      if (deltaY >= 64 || velocity >= 768) {
        dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
      }
      deltaY = 0
    }

    document.addEventListener('pointerdown', onPointerDown, { passive: true })
    document.addEventListener('pointermove', onPointerMove, { passive: true })
    document.addEventListener('pointerup', finishDrag, { passive: true })
    document.addEventListener('pointercancel', finishDrag, { passive: true })
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerup', finishDrag)
      document.removeEventListener('pointercancel', finishDrag)
    }
  }, [layout.shell, layout.supportsTwoPanes])

  return layout
}
