import { Check, ChevronDown, X } from 'lucide-react'
import { useEffect, useId, useRef } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { subtitlePresets } from '../../core/playback/subtitles'
import type { SubtitleStyle } from '../../core/playback/subtitles'
import './player.css'

type SubtitleFont = SubtitleStyle['font']
type SubtitleWeight = SubtitleStyle['weight']

const textColors = [
  { label: 'White', value: '#ffffff' },
  { label: 'Ivory', value: '#f5efe0' },
  { label: 'Silver', value: '#c7c7cc' },
  { label: 'Yellow', value: '#ffd60a' },
  { label: 'Cyan', value: '#64d2ff' },
  { label: 'Mint', value: '#30d158' },
]

const backgroundColors = [
  { label: 'Black', value: '#000000' },
  { label: 'Graphite', value: '#1c1c1e' },
  { label: 'Slate', value: '#2b2d36' },
  { label: 'Navy', value: '#0b1d36' },
  { label: 'Forest', value: '#0f2419' },
  { label: 'Warm', value: '#241b12' },
]

const edgeColors = [
  { label: 'Black', value: '#000000' },
  { label: 'White', value: '#ffffff' },
  { label: 'Graphite', value: '#1c1c1e' },
  { label: 'Navy', value: '#0b1d36' },
]

const fontOptions = [
  { value: 'default', label: 'Default' },
  { value: 'serif', label: 'Serif' },
  { value: 'mono', label: 'Mono' },
  { value: 'rounded', label: 'Rounded' },
] as const

const weightOptions = [
  { value: 'normal', label: 'Normal' },
  { value: 'medium', label: 'Medium' },
  { value: 'bold', label: 'Bold' },
] as const

const edgeOptions = [
  { value: 'none', label: 'None' },
  { value: 'shadow', label: 'Shadow' },
  { value: 'outline', label: 'Outline' },
  { value: 'raised', label: 'Raised' },
] as const

const alignmentOptions = [
  { value: 'start', label: 'Start' },
  { value: 'center', label: 'Center' },
  { value: 'end', label: 'End' },
] as const

const fontFamilies: Record<SubtitleFont, string> = {
  default: 'Inter, system-ui, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: '"SF Mono", ui-monospace, Menlo, monospace',
  rounded: 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif',
}

const fontWeights: Record<SubtitleWeight, number> = { normal: 400, medium: 500, bold: 700 }

export interface SubtitleAppearanceProps {
  style: SubtitleStyle
  onChange: (style: SubtitleStyle) => void
  onClose: () => void
}

export function SubtitleAppearance({ style, onChange, onClose }: SubtitleAppearanceProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const set = <K extends keyof SubtitleStyle>(key: K, value: SubtitleStyle[K]) =>
    onChange({ ...style, [key]: value })
  const activePreset = subtitlePresets.find((preset) => sameStyle(preset.style, style))?.name
  const hasEdge = style.edge !== 'none'
  const stageStyle = { '--subtitle-top': `${style.position}%` } as CSSProperties
  const sampleStyle: CSSProperties = {
    color: style.foreground,
    fontFamily: fontFamilies[style.font],
    fontWeight: fontWeights[style.weight],
    fontSize: `${16 * style.scale}px`,
    textShadow: edgeShadow(style),
    textAlign: style.alignment,
  }
  const sampleBox: CSSProperties = {
    background: withAlpha(style.backgroundColor, style.backgroundOpacity),
  }

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  return (
    <dialog
      className="sheet player-sheet player-sheet--appearance"
      ref={dialog}
      aria-labelledby={heading}
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div className="player-sheet-inner">
        <div className="player-sheet-head">
          <h2 id={heading}>Subtitle appearance</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="subtitle-preview">
          <div className="subtitle-stage" style={stageStyle}>
            <p className="subtitle-sample" style={sampleStyle}>
              <span className="subtitle-sample-box" style={sampleBox}>Wait for me. The sky is changing.</span>
            </p>
          </div>
        </div>

        <div className="preset-row" role="group" aria-label="Subtitle preset">
          {subtitlePresets.map((preset) => (
            <button
              key={preset.name}
              type="button"
              className="preset"
              aria-pressed={activePreset === preset.name}
              onClick={() => onChange({ ...preset.style })}
            >
              {preset.name}
            </button>
          ))}
        </div>

        <div className="player-sheet-body subtitle-settings">
          <Group title="Type">
            <SliderRow
              label="Size"
              value={style.scale}
              min={.75}
              max={2}
              step={.05}
              valueLabel={`${Math.round(style.scale * 100)}%`}
              onChange={(value) => set('scale', value)}
            />
            <SelectRow label="Font" value={style.font} options={fontOptions} onChange={(value) => set('font', value)} />
            <SelectRow label="Weight" value={style.weight} options={weightOptions} onChange={(value) => set('weight', value)} />
          </Group>

          <Group title="Readability">
            <ColorRow
              label="Text color"
              options={textColors}
              selected={style.foreground}
              onChange={(value) => set('foreground', value)}
            />
            <SelectRow label="Edge" value={style.edge} options={edgeOptions} onChange={(value) => set('edge', value)} />
            {hasEdge && (
              <ColorRow
                label="Edge color"
                options={edgeColors}
                selected={style.edgeColor}
                onChange={(value) => set('edgeColor', value)}
              />
            )}
            {hasEdge && (
              <SliderRow
                label="Edge size"
                value={style.edgeSize}
                min={0}
                max={6}
                step={.5}
                valueLabel={`${style.edgeSize}px`}
                onChange={(value) => set('edgeSize', value)}
              />
            )}
          </Group>

          <Group title="Box">
            <ColorRow
              label="Background"
              options={backgroundColors}
              selected={style.backgroundColor}
              onChange={(value) => set('backgroundColor', value)}
            />
            <SliderRow
              label="Opacity"
              value={style.backgroundOpacity}
              min={0}
              max={1}
              step={.05}
              valueLabel={style.backgroundOpacity === 0 ? 'Off' : `${Math.round(style.backgroundOpacity * 100)}%`}
              onChange={(value) => set('backgroundOpacity', value)}
            />
          </Group>

          <Group title="Placement">
            <SliderRow
              label="Position"
              value={style.position}
              min={0}
              max={100}
              step={1}
              valueLabel={`${Math.round(style.position)}%`}
              onChange={(value) => set('position', value)}
            />
            <SelectRow
              label="Alignment"
              value={style.alignment}
              options={alignmentOptions}
              onChange={(value) => set('alignment', value)}
            />
          </Group>

        </div>
      </div>
    </dialog>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="player-group-section">
      <h3 className="player-group-label">{title}</h3>
      <div className="player-group">{children}</div>
    </section>
  )
}

function SliderRow({ label, value, min, max, step, valueLabel, onChange }: {
  label: string
  value: number
  min: number
  max: number
  step: number
  valueLabel: string
  onChange: (value: number) => void
}) {
  const fill = `${((value - min) / (max - min)) * 100}%`
  return (
    <div className="setting-row">
      <div className="setting-head">
        <span className="setting-name">{label}</span>
        <span className="setting-value">{valueLabel}</span>
      </div>
      <input
        className="player-slider"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        aria-valuetext={valueLabel}
        style={{ '--fill': fill } as CSSProperties}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
    </div>
  )
}

function SelectRow<T extends string>({ label, value, options, onChange }: {
  label: string
  value: T
  options: ReadonlyArray<{ value: T; label: string }>
  onChange: (value: T) => void
}) {
  return (
    <label className="setting-row setting-row--select">
      <span className="setting-name">{label}</span>
      <span className="setting-select">
        <select value={value} onChange={(event) => {
          const option = options.find((option) => option.value === event.currentTarget.value)
          if (option) onChange(option.value)
        }}>
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </span>
    </label>
  )
}

function ColorRow({ label, options, selected, onChange }: {
  label: string
  options: ReadonlyArray<{ label: string; value: string }>
  selected: string
  onChange: (value: string) => void
}) {
  return (
    <div className="setting-row">
      <span className="setting-name">{label}</span>
      <div className="swatch-row" role="group" aria-label={label}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className="swatch"
            aria-label={option.label}
            aria-pressed={selected.toLowerCase() === option.value.toLowerCase()}
            onClick={() => onChange(option.value)}
          >
            <span className="swatch-dot" style={{ background: option.value }}>
              {selected.toLowerCase() === option.value.toLowerCase() && (
                <Check size={14} color={isLight(option.value) ? '#0b0b0c' : '#ffffff'} aria-hidden="true" />
              )}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

function sameStyle(a: SubtitleStyle, b: SubtitleStyle): boolean {
  return a.foreground === b.foreground &&
    a.backgroundColor === b.backgroundColor &&
    a.backgroundOpacity === b.backgroundOpacity &&
    a.font === b.font &&
    a.weight === b.weight &&
    a.edge === b.edge &&
    a.scale === b.scale &&
    a.position === b.position &&
    a.alignment === b.alignment &&
    a.edgeColor === b.edgeColor &&
    a.edgeSize === b.edgeSize
}

function edgeShadow({ edge, edgeColor, edgeSize }: SubtitleStyle): string | undefined {
  const size = Math.max(0, edgeSize)
  switch (edge) {
    case 'none':
      return undefined
    case 'shadow':
      return `0 ${size}px ${size * 2}px ${edgeColor}`
    case 'outline':
      return [
        `${-size}px 0 0 ${edgeColor}`, `${size}px 0 0 ${edgeColor}`,
        `0 ${-size}px 0 ${edgeColor}`, `0 ${size}px 0 ${edgeColor}`,
        `${-size}px ${-size}px 0 ${edgeColor}`, `${size}px ${-size}px 0 ${edgeColor}`,
        `${-size}px ${size}px 0 ${edgeColor}`, `${size}px ${size}px 0 ${edgeColor}`,
      ].join(', ')
    case 'raised':
      return `0 ${size}px 0 ${edgeColor}, 0 ${size * 2}px ${size * 2}px rgb(0 0 0 / 60%)`
  }
}

function withAlpha(hex: string, alpha: number): string {
  const value = hex.length === 7 ? Number.parseInt(hex.slice(1), 16) : Number.NaN
  if (Number.isNaN(value)) return `rgb(0 0 0 / ${alpha})`
  const red = (value >> 16) & 255
  const green = (value >> 8) & 255
  const blue = value & 255
  return `rgb(${red} ${green} ${blue} / ${alpha})`
}

function isLight(hex: string): boolean {
  const value = Number.parseInt(hex.slice(1), 16)
  if (Number.isNaN(value)) return false
  const red = (value >> 16) & 255
  const green = (value >> 8) & 255
  const blue = value & 255
  return .299 * red + .587 * green + .114 * blue > 150
}
