import { Artwork } from './Artwork'
import type { MetaPreview } from '../../core/models/stremio'

export function TitleFacts({ title, caption }: { title: MetaPreview; caption?: string }) {
  if (caption) {
    return (
      <span className="title-facts">
        <span>{caption}</span>
      </span>
    )
  }
  return (
    <span className="title-facts">
      {title.releaseInfo && <span>{title.releaseInfo}</span>}
      <span>{title.type === 'movie' ? 'Movie' : 'Series'}</span>
    </span>
  )
}

export function Poster({ title, onOpen, lazy = false, priority, rank, progress, caption, label }: {
  title: MetaPreview
  onOpen: (title: MetaPreview) => void
  lazy?: boolean
  priority?: boolean
  rank?: number
  progress?: number
  caption?: string
  label?: string
}) {
  return (
    <button type="button" className="poster" aria-label={label ?? title.name} onClick={() => onOpen(title)}>
      <span className="poster-image">
        <Artwork url={title.poster} fallback={title.background} lazy={lazy} priority={priority} label={title.name} />
        {rank !== undefined && <span className="poster-rank" aria-hidden="true">{rank}</span>}
        {progress !== undefined && progress > 0 && (
          <span className="poster-progress" aria-hidden="true">
            <span style={{ width: `${Math.min(100, Math.max(0, progress * 100))}%` }} />
          </span>
        )}
      </span>
      <span className="poster-copy">
        <span className="poster-name">{title.name}</span>
        <TitleFacts title={title} caption={caption} />
      </span>
    </button>
  )
}
