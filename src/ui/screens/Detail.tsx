import { Bookmark, Check, ChevronDown, Play, Star } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Episode, MediaType, MetaDetail, MetaPreview, StreamSource } from '../../core/models/stremio'
import type { PlayableTitle } from '../../core/playback/source'
import { mediaItemFromPreview, progressKey } from '../../core/library/stremioLibrary'
import type { ContinueItem, MediaItem } from '../../core/library/stremioLibrary'
import type { CatalogRepository } from '../../core/stremio/catalogRepository'
import { Artwork } from '../components/Artwork'
import { Feedback } from '../components/Feedback'
import { Sources } from './Sources'

type DetailState =
  | { status: 'loading' }
  | { status: 'ready'; detail: MetaDetail | null }
  | { status: 'error' }

interface DetailLibrary {
  saved: boolean
  watched: ReadonlySet<string>
  progress: readonly ContinueItem[]
  onLoad: (detail: MetaDetail) => void
  onSave: (item: MediaItem) => void
  onWatch: (item: MediaItem, episode: Episode | null) => void
}

export function Detail({ type, id, preview, repository, onSelectSource, onRequestTitle, library, episodeId }: {
  type: MediaType
  id: string
  preview?: MetaPreview
  repository: CatalogRepository
  onSelectSource?: (source: StreamSource, selection: Omit<PlayableTitle, 'source'>) => string | void
  onRequestTitle?: (item: MetaPreview) => void
  library: DetailLibrary
  episodeId?: string
}) {
  const [state, setState] = useState<DetailState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const onLoad = library.onLoad

  useEffect(() => {
    const controller = new AbortController()
    void repository.details(type, id, controller.signal).then(
      (detail) => {
        if (controller.signal.aborted) return
        if (detail) onLoad(detail)
        setState({ status: 'ready', detail })
      },
      () => { if (!controller.signal.aborted) setState({ status: 'error' }) },
    )
    return () => controller.abort()
  }, [repository, type, id, attempt, onLoad])

  function retry() {
    setState({ status: 'loading' })
    setAttempt((value) => value + 1)
  }

  return (
    <section className="screen detail">
      {state.status === 'ready' && state.detail && (
        <DetailContent detail={state.detail} repository={repository} onSelectSource={onSelectSource}
          onRequestTitle={onRequestTitle} library={library} preferredEpisode={episodeId} />
      )}
      {state.status === 'ready' && !state.detail && (
        <Feedback title="Title unavailable" message="The addon has no details for this title." />
      )}
      {state.status === 'error' && (
        <Feedback title="Details could not load" message="Check your connection and try again." kind="error"
          action={{ label: 'Retry details', run: retry }} />
      )}
      {state.status === 'loading' && (preview
        ? <DetailHero title={preview}><p className="screen-status" role="status">Loading details…</p></DetailHero>
        : <div className="detail-skeleton" role="status" aria-label="Loading details" />)}
    </section>
  )
}

function DetailContent({ detail, repository, onSelectSource, onRequestTitle, library, preferredEpisode }: {
  detail: MetaDetail
  repository: CatalogRepository
  onSelectSource?: (source: StreamSource, selection: Omit<PlayableTitle, 'source'>) => string | void
  onRequestTitle?: (item: MetaPreview) => void
  library: DetailLibrary
  preferredEpisode?: string
}) {
  const seasons = [...new Set(detail.videos.map((episode) => episode.season))].sort((a, b) => a - b)
  const initialEpisode = detail.videos.find((episode) => episode.id === preferredEpisode)
  const [season, setSeason] = useState(initialEpisode?.season ?? seasons[0])
  const [episodeId, setEpisodeId] = useState(preferredEpisode)
  const [showSources, setShowSources] = useState(false)
  const episodes = detail.videos.filter((episode) => episode.season === season)
  const selected = episodes.find((episode) => episode.id === episodeId) ?? episodes[0]
  const canPlay = detail.type === 'movie' || Boolean(selected)
  const item = mediaItemFromPreview(detail, detail.videos)
  const key = progressKey(detail.id, selected ?? null)
  const watched = library.watched.has(key)
  const resume = library.progress.find((entry) => progressKey(entry.item.id, entry.episode) === key)

  return (
    <>
      <DetailHero title={detail}>
        <button className="control control--primary play" type="button"
          onClick={() => { if (onRequestTitle) onRequestTitle(detail); else setShowSources(true) }} disabled={!canPlay}>
          <Play size={16} fill="currentColor" aria-hidden="true" />
          {onRequestTitle ? 'Ask host to play' : resume ? 'Resume' : 'Play'}
        </button>
        <button className="control detail-auxiliary" type="button" aria-pressed={library.saved}
          aria-label={library.saved ? 'Remove from library' : 'Save to library'} onClick={() => library.onSave(item)}>
          <Bookmark size={16} fill={library.saved ? 'currentColor' : 'none'} aria-hidden="true" />
          {library.saved ? 'Saved' : 'Save'}
        </button>
        {canPlay && (
          <button className="control detail-auxiliary" type="button" aria-pressed={watched}
            onClick={() => library.onWatch(item, selected ?? null)}>
            {watched && <Check size={16} aria-hidden="true" />}
            {watched ? 'Watched' : 'Mark watched'}
          </button>
        )}
        {selected && <span className="episode-position">S{selected.season} E{selected.episode}</span>}
      </DetailHero>
      {detail.type === 'series' && (
        <section className="detail-section" aria-labelledby="episodes-title">
          <div className="section-heading">
            <h2 id="episodes-title">Episodes</h2>
            {seasons.length > 0 && (
              <label className="season-select">
                <select className="control" aria-label="Season" value={season} onChange={(event) => {
                  setSeason(Number(event.target.value))
                  setEpisodeId(undefined)
                }}>
                  {seasons.map((number) => <option value={number} key={number}>{number === 0 ? 'Specials' : `Season ${number}`}</option>)}
                </select>
                <ChevronDown size={16} aria-hidden="true" />
              </label>
            )}
          </div>
          {episodes.length > 0
            ? <div className="episode-grid">
                {episodes.map((episode) => <EpisodeCard key={episode.id} episode={episode}
                  selected={episode.id === selected?.id} onSelect={() => setEpisodeId(episode.id)} />)}
              </div>
            : <Feedback title="No episodes available" />}
        </section>
      )}
      {(detail.cast.length > 0 || detail.director.length > 0) && (
        <section className="detail-section" aria-labelledby="credits-title">
          <h2 id="credits-title">Credits</h2>
          <dl className="inset">
            {detail.cast.length > 0 && <div><dt>Cast</dt><dd>{detail.cast.join(', ')}</dd></div>}
            {detail.director.length > 0 && <div><dt>Director</dt><dd>{detail.director.join(', ')}</dd></div>}
          </dl>
        </section>
      )}
      {showSources && <Sources repository={repository} type={detail.type} id={selected?.id ?? detail.id}
        title={selected?.title ?? detail.name} onClose={() => setShowSources(false)}
        onSelectSource={onSelectSource ? (source) => {
          const error = onSelectSource(source, {
            title: selected ? `${detail.name} · ${selected.title}` : detail.name,
            poster: selected?.thumbnail ?? detail.poster ?? undefined,
            media: { type: detail.type, id: selected?.id ?? detail.id },
            episode: selected ? { season: selected.season, episode: selected.episode } : undefined,
            library: { item, episode: selected ?? null },
            resumeAt: resume ? resume.positionMs / 1_000 : undefined,
          })
          if (!error) setShowSources(false)
          return error
        } : undefined} />}
    </>
  )
}

function DetailHero({ title, children }: { title: MetaPreview; children: React.ReactNode }) {
  return (
    <header className="detail-hero">
      <div className="detail-art"><Artwork url={title.background ?? title.poster} /></div>
      <div className="detail-scrim" aria-hidden="true" />
      <div className="detail-lead">
        {title.poster && title.background && (
          <div className="detail-poster" aria-hidden="true"><Artwork url={title.poster} /></div>
        )}
        <div className="detail-copy">
          <h1>{title.name}</h1>
          <div className="detail-facts">
            {title.releaseInfo && <span>{title.releaseInfo}</span>}
            {title.runtime && <span>{title.runtime}</span>}
            {title.imdbRating && <span className="rating"><Star size={13} aria-hidden="true" />{title.imdbRating} IMDb</span>}
          </div>
          {title.genres.length > 0 && <p className="detail-genres">{title.genres.join(', ')}</p>}
          {title.description && <p className="synopsis">{title.description}</p>}
          <div className="detail-actions">{children}</div>
        </div>
      </div>
    </header>
  )
}

function EpisodeCard({ episode, selected, onSelect }: { episode: Episode; selected: boolean; onSelect: () => void }) {
  return (
    <button className="episode-card" aria-label={episode.title} aria-pressed={selected} onClick={onSelect}>
      <span className="episode-image"><Artwork url={episode.thumbnail} lazy /></span>
      <span className="episode-copy">
        <span className="episode-title">{episode.episode}. {episode.title}</span>
        {episode.overview && <span className="episode-overview">{episode.overview}</span>}
      </span>
    </button>
  )
}
