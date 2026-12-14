import { describe, expect, test } from 'vitest'
import { computeTandemLayout, parseLayoutMode, sheetPlacement } from './tandemLayout'

describe('TandemLayout Android parity & web shell breakpoints', () => {
  test('navigation moves at the 600px medium width boundary', () => {
    const phone = computeTandemLayout(599, 800)
    const tablet = computeTandemLayout(600, 800)

    expect(phone.railWidth).toBe(0)
    expect(phone.shell).toBe('mobile')
    expect(phone.nav).toBe('tabs')

    expect(tablet.railWidth).toBe(84)
    expect(tablet.shell).toBe('mobile')
    expect(tablet.nav).toBe('rail')
  })

  test('landscape phone stays on the mobile rail shell instead of switching to desktop sidebar', () => {
    const phone = computeTandemLayout(932, 430)
    const wideShort = computeTandemLayout(940, 424)
    const tablet = computeTandemLayout(940, 620)

    expect(phone.wide).toBe(true)
    expect(phone.short).toBe(true)
    expect(phone.expanded).toBe(false)
    expect(phone.shell).toBe('mobile')
    expect(phone.nav).toBe('rail')
    expect(phone.railWidth).toBe(84)

    expect(wideShort.wide).toBe(true)
    expect(wideShort.short).toBe(true)
    expect(wideShort.expanded).toBe(false)

    expect(tablet.expanded).toBe(true)
    expect(tablet.shell).toBe('desktop')
    expect(tablet.nav).toBe('sidebar')
  })

  test('landscape with phone proportions uses compact height at the boundary', () => {
    expect(computeTandemLayout(1066, 480).short).toBe(true)
    expect(computeTandemLayout(900, 540).short).toBe(false)
  })

  test('iPad portrait 834x1112 lands on the Android 84px rail and desktop 840+ switches to desktop sidebar', () => {
    const ipadPortrait = computeTandemLayout(834, 1112)
    expect(ipadPortrait.wide).toBe(true)
    expect(ipadPortrait.supportsTwoPanes).toBe(true)
    expect(ipadPortrait.expanded).toBe(false)
    expect(ipadPortrait.shell).toBe('mobile')
    expect(ipadPortrait.nav).toBe('rail')
    expect(ipadPortrait.railWidth).toBe(84)
    expect(sheetPlacement(ipadPortrait, true)).toBe('center')

    const desktopMin = computeTandemLayout(840, 800)
    expect(desktopMin.expanded).toBe(true)
    expect(desktopMin.shell).toBe('desktop')
    expect(desktopMin.nav).toBe('sidebar')

    const desktop1440 = computeTandemLayout(1440, 900)
    expect(desktop1440.shell).toBe('desktop')
    expect(desktop1440.nav).toBe('sidebar')
  })

  test('forced phone mode keeps single-column chrome at desktop size', () => {
    const layout = computeTandemLayout(1280, 800, 'phone')

    expect(layout.wide).toBe(false)
    expect(layout.expanded).toBe(false)
    expect(layout.supportsTwoPanes).toBe(false)
    expect(layout.railWidth).toBe(0)
    expect(layout.phoneContentLimit).toBe(540)
    expect(layout.shell).toBe('mobile')
    expect(layout.nav).toBe('tabs')
    expect(sheetPlacement(layout, true)).toBe('bottom')
  })

  test('forced tablet mode uses compact 72px rail on narrow windows', () => {
    const layout = computeTandemLayout(360, 800, 'tablet')

    expect(layout.wide).toBe(true)
    expect(layout.supportsTwoPanes).toBe(false)
    expect(layout.railWidth).toBe(72)
    expect(layout.nav).toBe('rail')
    expect(sheetPlacement(layout, true)).toBe('bottom')
  })

  test('missing or unknown layout preference defaults to auto', () => {
    expect(parseLayoutMode(null)).toBe('auto')
    expect(parseLayoutMode('unknown')).toBe('auto')
    expect(parseLayoutMode('PHONE')).toBe('phone')
    expect(parseLayoutMode('TABLET')).toBe('tablet')
  })

  test('sheets follow window shape and playback keeps portrait sheets at the bottom', () => {
    const phone = computeTandemLayout(390, 844)
    const tablet = computeTandemLayout(800, 1280)
    const landscape = computeTandemLayout(940, 424)

    expect(sheetPlacement(phone, true)).toBe('bottom')
    expect(sheetPlacement(tablet, true)).toBe('center')
    expect(sheetPlacement(tablet, false)).toBe('bottom')
    expect(sheetPlacement(landscape, true)).toBe('trailing')
    expect(sheetPlacement(landscape, false)).toBe('trailing')
  })
})
