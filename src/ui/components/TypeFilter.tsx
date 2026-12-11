import { ChevronDown, Check } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import type { TypeFilter as Filter } from '../../core/stremio/catalogRepository'

const options: ReadonlyArray<readonly [Filter, string]> = [
  ['all', 'All titles'],
  ['movie', 'Movies'],
  ['series', 'Series'],
]

export function TypeFilter({ value, onChange }: { value: Filter; onChange: (value: Filter) => void }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    root.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus()
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [open])

  function choose(filter: Filter) {
    onChange(filter)
    setOpen(false)
    trigger.current?.focus()
  }

  function onKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
      trigger.current?.focus()
      return
    }
    if (event.key === 'Tab') {
      setOpen(false)
      return
    }
    const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!direction) return
    event.preventDefault()
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
    const current = buttons.findIndex((button) => button === document.activeElement)
    buttons[(current + direction + buttons.length) % buttons.length]?.focus()
  }

  return (
    <div className="filter" ref={root}>
      <button
        type="button" className={`control filter-trigger${value === 'all' ? '' : ' is-selected'}`}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? 'type-options' : undefined}
        onClick={() => setOpen(!open)} ref={trigger}
      >
        {options.find(([key]) => key === value)?.[1]}
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div className="filter-options" id="type-options" role="listbox" aria-label="Title type" onKeyDown={onKeys}>
          {options.map(([key, text]) => (
            <button type="button" key={key} role="option" aria-selected={value === key} tabIndex={-1} onClick={() => choose(key)}>
              {text}{value === key && <Check size={16} aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
