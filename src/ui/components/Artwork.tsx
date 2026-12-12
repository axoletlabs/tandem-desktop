import { Film } from 'lucide-react'
import { useState } from 'react'
import { preload } from 'react-dom'
import { native } from '../../native'

type Art = { url?: string | null; fallback?: string | null; lazy?: boolean; priority?: boolean }

export function Artwork(props: Art) {
  // Reset both failure and fade state when a recycled tile changes its artwork.
  return <ArtworkImage key={JSON.stringify([props.url, props.fallback])} {...props} />
}

function ArtworkImage({ url, fallback, lazy, priority }: Art) {
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const candidates = [...new Set([url, fallback])].filter((value): value is string => !!value && /^https?:\/\//i.test(value))
  const src = candidates[attempt] && native.artworkUrl(candidates[attempt])
  if (priority && src) preload(src, { as: 'image', fetchPriority: 'high' })
  const failed = () => setAttempt(attempt + 1)
  return (
    <span className="artwork" aria-hidden="true">
      {src
        ? <img key={src} src={src} alt="" loading={lazy ? 'lazy' : 'eager'} decoding="async"
            fetchPriority={priority ? 'high' : 'auto'} className={loaded ? 'is-loaded' : undefined}
            onLoad={(event) => {
              if (event.currentTarget.naturalWidth <= 1) failed()
              else setLoaded(true)
            }} onError={failed} />
        : <Film className="artwork-fallback" size={24} strokeWidth={1.5} />}
    </span>
  )
}
