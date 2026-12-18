import { isObject } from '../stremio/json'

export interface SubtitleStyle {
  foreground: string
  backgroundColor: string
  backgroundOpacity: number
  font: 'default' | 'serif' | 'mono' | 'rounded'
  weight: 'normal' | 'medium' | 'bold'
  edge: 'none' | 'shadow' | 'outline' | 'raised'
  scale: number
  position: number
  alignment: 'start' | 'center' | 'end'
  edgeColor: string
  edgeSize: number
}

export const defaultSubtitleStyle: SubtitleStyle = {
  foreground: '#FFFFFF',
  backgroundColor: '#000000',
  backgroundOpacity: 0,
  font: 'default',
  weight: 'medium',
  edge: 'shadow',
  scale: 1,
  position: 91,
  alignment: 'center',
  edgeColor: '#000000',
  edgeSize: 2,
}

/** Said on an addon subtitle whose file the player could not load. */
export const subtitleFailure = 'Subtitle could not load.'

export const subtitlePresets: ReadonlyArray<{ name: string; style: SubtitleStyle }> = [
  { name: 'Default', style: defaultSubtitleStyle },
  { name: 'Cinema', style: { ...defaultSubtitleStyle, foreground: '#F5EFE0', edge: 'outline', edgeSize: 1.5, scale: 1.1 } },
  { name: 'High contrast', style: { ...defaultSubtitleStyle, backgroundOpacity: .88, weight: 'bold', edge: 'outline', edgeSize: 2.5, scale: 1.15 } },
  { name: 'Minimal', style: { ...defaultSubtitleStyle, edgeSize: 1, scale: .85, weight: 'normal' } },
]

const color = /^#[0-9a-f]{6}$/i
const fonts = ['default', 'serif', 'mono', 'rounded'] as const
const weights = ['normal', 'medium', 'bold'] as const
const edges = ['none', 'shadow', 'outline', 'raised'] as const
const alignments = ['start', 'center', 'end'] as const

function choice<T extends string>(value: unknown, options: readonly T[], fallback: T): T {
  return options.find((option) => option === value) ?? fallback
}

function bounded(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
}

function hex(value: unknown, fallback: string): string {
  return typeof value === 'string' && color.test(value) ? value : fallback
}

export function readSubtitleStyle(raw?: string | null): SubtitleStyle {
  try {
    const value: unknown = raw ? JSON.parse(raw) : null
    if (!isObject(value)) return defaultSubtitleStyle
    return {
      foreground: hex(value.foreground, defaultSubtitleStyle.foreground),
      backgroundColor: hex(value.backgroundColor, defaultSubtitleStyle.backgroundColor),
      edgeColor: hex(value.edgeColor, defaultSubtitleStyle.edgeColor),
      backgroundOpacity: bounded(value.backgroundOpacity, 0, 1, defaultSubtitleStyle.backgroundOpacity),
      scale: bounded(value.scale, .75, 2, defaultSubtitleStyle.scale),
      position: bounded(value.position, 0, 100, defaultSubtitleStyle.position),
      edgeSize: bounded(value.edgeSize, 0, 6, defaultSubtitleStyle.edgeSize),
      font: choice(value.font, fonts, defaultSubtitleStyle.font),
      weight: choice(value.weight, weights, defaultSubtitleStyle.weight),
      edge: choice(value.edge, edges, defaultSubtitleStyle.edge),
      alignment: choice(value.alignment, alignments, defaultSubtitleStyle.alignment),
    }
  } catch {
    return defaultSubtitleStyle
  }
}

/** Browsers accept WebVTT tracks. Keep the timestamps and text when an addon serves SRT. */
export function webVtt(text: string): string {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (/^WEBVTT\b/.test(normalized)) return normalized
  if (!/^\s*(?:\d+\s*\n)?\d{2,}:\d{2}:\d{2}[,.]\d{3}\s+-->/m.test(normalized)) {
    throw new Error('This subtitle format needs the desktop player.')
  }
  const timing = /^(\d{2,}:\d{2}:\d{2})[,.](\d{3})([ \t]+-->[ \t]+)(\d{2,}:\d{2}:\d{2})[,.](\d{3}).*$/gm
  return 'WEBVTT\n\n' + normalized.trim().replace(timing, '$1.$2$3$4.$5') + '\n'
}
