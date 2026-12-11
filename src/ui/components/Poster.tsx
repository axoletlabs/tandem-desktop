import { Artwork } from './Artwork'
import type { MetaPreview } from '../../core/models/stremio'

export function TitleFacts({ title }: { title: MetaPreview }) {
  return (
    <span className="title-facts">
      {title.releaseInfo && <span>{title.releaseInfo}</span>}
      <span>{title.type === 'movie' ? 'Movie' : 'Series'}</span>
    </span>
  )
}

export function Poster({ title, onOpen, lazy = false }: {
  title: MetaPreview
  onOpen: (title: MetaPreview) => void
  lazy?: boolean
}) {
  return (
    <button className="poster" aria-label={title.name} onClick={() => onOpen(title)}>
      <span className="poster-image">
        <Artwork url={title.poster} lazy={lazy} />
      </span>
      <span className="poster-copy">
        <span className="poster-name">{title.name}</span>
        <TitleFacts title={title} />
      </span>
    </button>
  )
}
