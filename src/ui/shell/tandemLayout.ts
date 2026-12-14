/**
 * Direct TypeScript port of Android's AdaptiveLayout.kt (`TandemLayout`, `SheetPlacement`,
 * and `LayoutMode`) extended with the web shell mapping from `docs/web-platform-plan.md`:
 *
 * - width < 600px: Android mobile shell with bottom tab bar
 * - 600–839px, or >= 840px while `short` (e.g. landscape phone 932x430): Android mobile shell with 84px rail
 * - >= 840px and not `short`: Desktop shell with sidebar
 */

export type LayoutMode = 'auto' | 'phone' | 'tablet'
export type ShellKind = 'mobile' | 'desktop'
export type NavKind = 'tabs' | 'rail' | 'sidebar'
export type SheetPlacement = 'bottom' | 'center' | 'trailing'

export interface TandemLayout {
  width: number
  height: number
  mode: LayoutMode
  landscape: boolean
  wide: boolean
  supportsTwoPanes: boolean
  phoneContentLimit: number | null
  short: boolean
  expanded: boolean
  railWidth: number
  shell: ShellKind
  nav: NavKind
}

export function parseLayoutMode(raw: string | null | undefined): LayoutMode {
  const normalized = raw?.trim().toLowerCase()
  if (normalized === 'phone') return 'phone'
  if (normalized === 'tablet') return 'tablet'
  return 'auto'
}

export function computeTandemLayout(width: number, height: number, mode: LayoutMode = 'auto'): TandemLayout {
  const safeWidth = Math.max(0, width)
  const safeHeight = Math.max(0, height)
  const landscape = safeWidth > safeHeight
  const wide = mode === 'auto' ? safeWidth >= 600 : mode === 'tablet'
  const supportsTwoPanes = wide && safeWidth >= 600
  const phoneContentLimit = mode === 'phone' ? 540 : null
  const short = safeHeight < 480 || (landscape && safeHeight < 540 && safeWidth >= safeHeight * 1.7)
  const expanded = wide && safeWidth >= 840 && !short
  const railWidth = !wide ? 0 : safeWidth < 600 ? 72 : expanded ? 96 : 84
  const shell: ShellKind = expanded ? 'desktop' : 'mobile'
  const nav: NavKind = !wide ? 'tabs' : expanded ? 'sidebar' : 'rail'

  return {
    width: safeWidth,
    height: safeHeight,
    mode,
    landscape,
    wide,
    supportsTwoPanes,
    phoneContentLimit,
    short,
    expanded,
    railWidth,
    shell,
    nav,
  }
}

export function sheetPlacement(layout: Pick<TandemLayout, 'supportsTwoPanes' | 'landscape'>, modal: boolean): SheetPlacement {
  if (layout.supportsTwoPanes && layout.landscape) return 'trailing'
  if (layout.supportsTwoPanes && modal) return 'center'
  return 'bottom'
}
