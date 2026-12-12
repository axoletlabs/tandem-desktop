import { useState } from 'react'
import { preload } from 'react-dom'
import type { CSSProperties } from 'react'
import { native } from '../../native'
import './artwork.css'

type Art = { url?: string | null; fallback?: string | null; lazy?: boolean; priority?: boolean; label?: string }

export function Artwork(props: Art) {
  // Reset both failure and fade state when a recycled tile changes its artwork.
  return <ArtworkImage key={JSON.stringify([props.url, props.fallback, props.label])} {...props} />
}

function ArtworkImage({ url, fallback, lazy, priority, label }: Art) {
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const candidates = [...new Set([url, fallback])].filter((value): value is string => !!value && /^https?:\/\//i.test(value))
  const src = candidates[attempt] && native.artworkUrl(candidates[attempt])
  if (priority && src) preload(src, { as: 'image', fetchPriority: 'high' })
  const failed = () => setAttempt(attempt + 1)
  const name = label?.trim()
  return (
    <span className="artwork" aria-hidden="true" style={name ? artBackdrop(name) : undefined}>
      {name && (
        <span className="artwork-placeholder">
          <span className="artwork-placeholder-title">{name}</span>
        </span>
      )}
      {src && <img key={src} src={src} alt="" loading={lazy ? 'lazy' : 'eager'} decoding="async"
        fetchPriority={priority ? 'high' : 'auto'} className={loaded ? 'is-loaded' : undefined}
        onLoad={(event) => {
          if (event.currentTarget.naturalWidth <= 1) failed()
          else setLoaded(true)
        }} onError={failed} />}
    </span>
  )
}

/**
 * A soft duotone derived from the title itself, so a card without artwork is still a distinct,
 * stable surface instead of a grey glyph tile. Same title always paints the same pair.
 */
function artBackdrop(name: string): CSSProperties {
  let hash = 0
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) | 0
  }
  hash = Math.abs(hash)
  const hue = hash % 360
  const partner = (hue + 38 + (hash >> 7) % 74) % 360
  return {
    backgroundImage: `radial-gradient(130% 95% at 20% 4%, hsl(${hue} 44% 36% / .92), transparent 62%),`
      + `linear-gradient(154deg, hsl(${hue} 36% 27%), hsl(${partner} 34% 13%))`,
  }
}
