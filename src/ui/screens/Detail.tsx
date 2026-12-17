import {
  ArrowLeft, ArrowUpRight, Bookmark, Check, ChevronDown, ChevronLeft, ChevronRight, Clapperboard, Play, Star, X,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Episode, MediaType, MetaDetail, MetaPreview, StreamSource } from '../../core/models/stremio'
import { sourceForStream, webStreamUnavailableReason } from '../../core/playback/source'
import type { PlayableTitle } from '../../core/playback/source'
import { mediaItemFromPreview, progressKey } from '../../core/library/stremioLibrary'
import type { ContinueItem, MediaItem } from '../../core/library/stremioLibrary'
import type { CatalogRepository } from '../../core/stremio/catalogRepository'
import { mark } from '../../native/timing'
import { native } from '../../native'
import { capabilitiesOf } from '../../native/types'
import { Artwork } from '../components/Artwork'
import { Feedback } from '../components/Feedback'
import { useTorrentsAvailable } from '../useTorrentsAvailable'
import { Sources } from './Sources'
import { defaultEpisode, episodeLabel, openingSeason, resumeEntry, seasonEpisodes } from './episodeHelpers'
import './detail.css'
import { openSheet } from '../components/sheet'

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

export function Detail({ type, id, preview, repository, onSelectSource, onRequestTitle, library, episodeId, onBack }: {
  type: MediaType
  id: string
  preview?: MetaPreview
  repository: CatalogRepository
  onSelectSource?: (source: StreamSource, selection: Omit<PlayableTitle, 'source'>) => string | void
  onRequestTitle?: (item: MetaPreview) => void
  library: DetailLibrary
  episodeId?: string
  onBack: () => void
}) {
  const [state, setState] = useState<DetailState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const onLoad = library.onLoad

  useEffect(() => {
    const controller = new AbortController()
    void repository.details(type, id, controller.signal).then(
      (detail) => {
        if (controller.signal.aborted) return
        mark('detail')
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

  const status = state.status === 'ready' ? 'unavailable' : state.status
  return (
    <section className="screen detail">
      {state.status === 'ready' && state.detail
        ? <DetailContent detail={state.detail} repository={repository} onSelectSource={onSelectSource}
            onRequestTitle={onRequestTitle} library={library} preferredEpisode={episodeId} onBack={onBack} />
        : <DetailStateView preview={preview} status={status} retry={retry} onBack={onBack} />}
    </section>
  )
}

/** Loading, empty and error keep the floating Back so a broken title never traps the reader. */
function DetailStateView({ preview, status, retry, onBack }: {
  preview?: MetaPreview
  status: 'loading' | 'unavailable' | 'error'
  retry: () => void
  onBack: () => void
}) {
  const background = status === 'loading' ? (preview?.background ?? preview?.poster) : undefined
  return (
    <header className="detail-hero detail-hero--state">
      {background && <div className="detail-art"><Artwork url={background} /></div>}
      {background && <div className="detail-scrim" aria-hidden="true" />}
      <button className="detail-back" type="button" onClick={onBack} aria-label="Back">
        <ArrowLeft size={16} aria-hidden="true" /><span>Back</span>
      </button>
      <div className="detail-state">
        {status === 'loading' && (preview
          ? <div className="detail-state-copy">
              <h1 className="detail-title"><span className="detail-title-text">{preview.name}</span></h1>
              <p className="screen-status" role="status">Loading details…</p>
            </div>
          : <div className="detail-skeleton" role="status" aria-label="Loading details" />)}
        {status === 'unavailable' && (
          <Feedback title="Title unavailable" message="The addon has no details for this title." />
        )}
        {status === 'error' && (
          <Feedback title="Details could not load" message="Check your connection and try again." kind="error"
            action={{ label: 'Retry details', run: retry }} />
        )}
      </div>
    </header>
  )
}

function DetailContent({ detail, repository, onSelectSource, onRequestTitle, library, preferredEpisode, onBack }: {
  detail: MetaDetail
  repository: CatalogRepository
  onSelectSource?: (source: StreamSource, selection: Omit<PlayableTitle, 'source'>) => string | void
  onRequestTitle?: (item: MetaPreview) => void
  library: DetailLibrary
  preferredEpisode?: string
  onBack: () => void
}) {
  const hero = useRef<HTMLElement>(null)
  const seasons = [...new Set(detail.videos.map((episode) => episode.season))].sort((a, b) => a - b)
  const initial = detail.videos.find((episode) => episode.id === preferredEpisode)
  const [season, setSeason] = useState(() => initial?.season ?? openingSeason(seasons, detail.id, library.progress))
  // A selection is always explicit. Until an episode is picked the hero is the
  // series, and nothing is highlighted or played behind the reader's back.
  const [selectedId, setSelectedId] = useState(initial?.id)
  const [showSources, setShowSources] = useState(false)
  const [overviewOpen, setOverviewOpen] = useState(false)
  const [unavailableSourceNotice, setUnavailableSourceNotice] = useState<{ id: string; text: string }>()
  const [stillReady, setStillReady] = useState<string>()
  const stopWarmup = useRef<() => void>(undefined)

  const series = detail.type === 'series'
  const episodes = seasonEpisodes(detail.videos, season ?? 0)
  const selected = series ? detail.videos.find((episode) => episode.id === selectedId) : undefined
  // What Play opens while the hero shows the whole series.
  const fallback = series ? defaultEpisode(episodes, detail.id, library.watched, library.progress) : undefined
  const target = selected ?? fallback
  const sourceId = series ? target?.id : detail.id
  const canPlay = !series || Boolean(target)
  const resume = resumeEntry(library.progress, detail.id, series ? target ?? null : null)
  const mayWarm = canPlay && !onRequestTitle && Boolean(onSelectSource)
  const caps = capabilitiesOf(native)
  const torrents = useTorrentsAvailable()
  const webSourceNote = !torrents && unavailableSourceNotice && unavailableSourceNotice.id === sourceId
    ? unavailableSourceNotice.text
    : undefined
  useEffect(() => {
    if (!mayWarm || !sourceId) return
    const controller = new AbortController()
    let release: (() => void) | undefined
    stopWarmup.current = () => {
      controller.abort()
      release?.()
    }
    if (torrents) setUnavailableSourceNotice(undefined)
    void repository.sources(detail.type, sourceId, controller.signal).then((entries) => {
      if (controller.signal.aborted) return
      if (!torrents) {
        const policy = { torrents: false, allowHeaderHls: caps.mse ?? !caps.nativeHls }
        const playable = entries.some((entry) => !webStreamUnavailableReason(entry.source, policy))
        if (entries.length > 0 && !playable) {
          const allTorrents = entries.every((entry) => !entry.source.url && Boolean(entry.source.infoHash))
          setUnavailableSourceNotice({
            id: sourceId,
            text: allTorrents
              ? native.computer
                ? 'Only torrent sources found. Pair this phone with your computer to play them, under Settings.'
                : 'Only torrent sources found. Play in Tandem for Windows or Android, or add a direct or debrid addon.'
              : 'No source here can play in this browser. Try another addon or open Tandem on Windows or Android.',
          })
        } else {
          setUnavailableSourceNotice(undefined)
        }
        return
      }
      release = native.engine.preload?.(entries.flatMap(({ source }) => {
        const stream = sourceForStream(source)
        return stream?.kind === 'torrent' ? [stream.request] : []
      }))
    }).catch(() => undefined) // The sheet retries failures and presents its own error state.
    return stopWarmup.current
  }, [repository, detail.type, sourceId, mayWarm, torrents, caps.nativeHls, caps.mse])

  /** Selecting shows the episode in the hero, so bring the hero back when the rail was reached by scrolling. */
  function selectEpisode(episode: Episode | undefined) {
    setSelectedId(episode?.id)
    if (!episode) return
    const page = hero.current?.closest('main')
    if (page && page.scrollTop > 0) {
      page.scrollTo({
        top: 0,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      })
    }
  }

  /** Opens the source picker. What it will play is selected first, so the hero and the sheet agree. */
  function startPlayback(episode?: Episode) {
    if (onRequestTitle) {
      onRequestTitle(detail)
      return
    }
    const chosen = series ? episode ?? target : undefined
    if (series) setSelectedId(chosen?.id)
    setShowSources(true)
  }

  function changeSeason(next: number) {
    setSeason(next)
    setSelectedId(undefined)
  }

  const item = mediaItemFromPreview(detail, detail.videos)
  const watched = library.watched.has(progressKey(detail.id, selected ?? null))
  const rating = detail.imdbRating?.trim() || undefined
  const imdb = detail.id.startsWith('tt')
  const description = detail.description?.trim() || null
  const overview = selected?.overview?.trim() || description
  const facts = selected
    ? [`Episode ${selected.episode} of ${episodes.length}`, episodeDate(selected.released)]
      .filter((value): value is string => Boolean(value))
    : [series ? 'Series' : 'Movie', detail.releaseInfo, detail.runtime].filter((value): value is string => Boolean(value))
  const genres = [...new Set(detail.genres.filter((genre) => genre.trim().length > 0))]
  const trailer = detail.trailer
  const people = castAndCrew(detail)
  const playLabel = onRequestTitle ? 'Ask host to play'
    : !series || selected ? (resume ? 'Resume' : 'Play')
      : fallback ? `${resume ? 'Resume' : 'Play'} ${episodeLabel(fallback)}` : 'Play'
  const selectionTitle = target ? `${detail.name} · ${target.title}` : detail.name
  const stillUrl = selected?.thumbnail && /^https?:\/\//i.test(selected.thumbnail) ? selected.thumbnail : undefined
  const stillSrc = stillUrl ? native.artworkUrl(stillUrl) : undefined
  // The episode's still replaces the poster only once it has decoded, so neither layer flashes.
  const stillShown = stillUrl !== undefined && stillReady === stillUrl

  return (
    <>
      <header className="detail-hero" ref={hero}>
        <div className="detail-art"><Artwork url={detail.background ?? detail.poster} /></div>
        {stillSrc && (
          <div className={`detail-art detail-art--still${stillShown ? ' is-shown' : ''}`} aria-hidden="true">
            <img key={stillSrc} src={stillSrc} alt="" decoding="async" onLoad={(event) => {
              if (stillUrl && event.currentTarget.naturalWidth > 1) setStillReady(stillUrl)
            }} />
          </div>
        )}
        <div className="detail-scrim" aria-hidden="true" />
        <button className="detail-back" type="button" onClick={onBack} aria-label="Back">
          <ArrowLeft size={16} aria-hidden="true" /><span>Back</span>
        </button>
        <div className="detail-lead">
          {(stillSrc || (detail.poster && detail.background)) && (
            <div className="detail-poster">
              {detail.poster && detail.background && (
                <div className={`detail-poster-art${stillShown ? ' is-behind' : ''}`}><Artwork url={detail.poster} /></div>
              )}
              {stillSrc && (
                <div className={`detail-still${stillShown ? ' is-shown' : ''}`} aria-hidden="true">
                  <img className="detail-still-fill" src={stillSrc} alt="" decoding="async" />
                  <img className="detail-still-frame" src={stillSrc} alt="" decoding="async" />
                </div>
              )}
            </div>
          )}
          <div className="detail-copy">
            <div className="detail-title-block" key={selected?.id ?? 'title'}>
              {selected && (
                <div className="detail-crumb">
                  <button type="button" className="detail-crumb-series" title="Show the whole series"
                    onClick={() => selectEpisode(undefined)}>
                    {detail.name}<ChevronRight size={16} aria-hidden="true" />
                  </button>
                  <span className="detail-tag">{episodeLabel(selected)}</span>
                </div>
              )}
              <h1 className="detail-title">
                <span className={`detail-title-text${selected ? ' detail-title-text--episode' : ''}`}>
                  {selected ? selected.title : detail.name}
                </span>
              </h1>
            </div>
            {(facts.length > 0 || rating) && (
              <div className="detail-meta">
                {facts.map((fact) => <span className="detail-meta-item" key={fact}>{fact}</span>)}
                {imdb && rating
                  ? <button type="button" className="detail-imdb" onClick={() => openLink(imdbTitleUrl(detail.id))}>
                      <Star size={12} aria-hidden="true" />{rating} IMDb<ArrowUpRight size={12} aria-hidden="true" />
                    </button>
                  : rating ? <span className="detail-meta-item">{rating} IMDb</span> : null}
              </div>
            )}
            {!selected && genres.length > 0 && (
              <div className="detail-genres">
                {genres.map((genre) => <span className="genre-chip" key={genre}>{genre}</span>)}
              </div>
            )}
            {overview && <Synopsis text={overview} onMore={() => setOverviewOpen(true)} />}
            <div className="detail-actions">
              <button className="control control--primary play" type="button" onClick={() => startPlayback()}
                disabled={!canPlay}>
                <Play size={16} fill="currentColor" aria-hidden="true" />
                {playLabel}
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
              {trailer && (
                <button className="control detail-auxiliary" type="button"
                  onClick={() => openLink(`https://www.youtube.com/watch?v=${encodeURIComponent(trailer)}`)}>
                  <Clapperboard size={16} aria-hidden="true" />Trailer
                </button>
              )}
            </div>
            {webSourceNote && (
              <p className="detail-web-note" role="status">
                {webSourceNote}
              </p>
            )}
          </div>
        </div>
      </header>

      <div className="detail-body">
        {series && episodes.length > 0 && (
          <section className="detail-section" aria-labelledby="episodes-title">
            <div className="section-heading detail-heading">
              <div className="detail-heading-lead">
                <h2 id="episodes-title">Episodes</h2>
                <span className="detail-count">{episodes.length === 1 ? '1 episode' : `${episodes.length} episodes`}</span>
              </div>
              {seasons.length > 1 && (
                <label className="season-select">
                  <select aria-label="Season" value={season} onChange={(event) => changeSeason(Number(event.target.value))}>
                    {seasons.map((number) => (
                      <option value={number} key={number}>{number === 0 ? 'Specials' : `Season ${number}`}</option>
                    ))}
                  </select>
                  <ChevronDown size={16} aria-hidden="true" />
                </label>
              )}
            </div>
            <EpisodeRail episodes={episodes} selectedId={selected?.id} mediaId={detail.id}
              watchedEpisodes={library.watched}
              onSelect={(episode) => selectEpisode(selected?.id === episode.id ? undefined : episode)}
              onPlay={startPlayback} />
          </section>
        )}

        {people.length > 0 && (
          <section className="detail-section" aria-labelledby="cast-title">
            <div className="section-heading detail-heading">
              <h2 id="cast-title">Cast &amp; crew</h2>
              {imdb && (
                <button type="button" className="cast-credits" onClick={() => openLink(imdbCreditsUrl(detail.id))}>
                  Full credits on IMDb<ArrowUpRight size={13} aria-hidden="true" />
                </button>
              )}
            </div>
            <div className="rail-viewport">
              <ul className="cast-row">
                {people.map((person) => (
                  <li className="cast-person" key={`${person.role}|${person.name}`}>
                    <span className="cast-avatar" aria-hidden="true">{initials(person.name)}</span>
                    <span className="cast-name">{person.name}</span>
                    <span className="cast-role">{person.role}</span>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}
      </div>

      {showSources && <Sources repository={repository} type={detail.type} id={target?.id ?? detail.id}
        title={selectionTitle} onClose={() => { stopWarmup.current?.(); setShowSources(false) }}
        onSelectSource={onSelectSource ? (source) => {
          const error = onSelectSource(source, {
            title: selectionTitle,
            poster: target?.thumbnail ?? detail.poster ?? undefined,
            background: detail.background ?? undefined,
            media: { type: detail.type, id: target?.id ?? detail.id },
            episode: target ? { season: target.season, episode: target.episode } : undefined,
            library: { item, episode: target ?? null },
            resumeAt: resume ? resume.positionMs / 1_000 : undefined,
          })
          if (!error) {
            if (source.url) stopWarmup.current?.()
            setShowSources(false)
          }
          return error
        } : undefined} />}
      {overviewOpen && overview && (
        <OverviewSheet name={selected ? `${detail.name} · ${episodeLabel(selected)}` : detail.name}
          description={overview} onClose={() => setOverviewOpen(false)} />
      )}
    </>
  )
}

function EpisodeRail({ episodes, selectedId, mediaId, watchedEpisodes, onSelect, onPlay }: {
  episodes: readonly Episode[]
  selectedId?: string
  mediaId: string
  watchedEpisodes: ReadonlySet<string>
  onSelect: (episode: Episode) => void
  onPlay: (episode: Episode) => void
}) {
  const row = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState({ previous: false, next: false })
  const revealed = useRef(false)

  // An episode that arrives selected, such as one being resumed, starts in view.
  // Later selections are clicks on cards that are already on screen.
  useLayoutEffect(() => {
    const element = row.current
    if (!element || revealed.current || !selectedId) return
    revealed.current = true
    const card = Array.from(element.children).find((child) => (child as HTMLElement).dataset.episode === selectedId)
    if (!(card instanceof HTMLElement) || element.scrollWidth <= element.clientWidth) return
    const left = card.offsetLeft - (element.clientWidth - card.offsetWidth) / 2
    if (left > 0) element.scrollTo({ left, behavior: 'instant' })
  }, [selectedId])

  useLayoutEffect(() => {
    const element = row.current
    if (!element) return
    const updateOverflow = () => {
      const { scrollLeft, scrollWidth, clientWidth } = element
      const previous = scrollLeft > 2
      const next = scrollLeft + clientWidth < scrollWidth - 2
      setOverflow((current) => current.previous === previous && current.next === next ? current : { previous, next })
    }
    const observer = new ResizeObserver(updateOverflow)
    observer.observe(element)
    element.addEventListener('scroll', updateOverflow, { passive: true })
    updateOverflow()
    return () => {
      observer.disconnect()
      element.removeEventListener('scroll', updateOverflow)
    }
  }, [episodes])

  function scroll(direction: number) {
    const element = row.current
    if (!element) return
    element.scrollBy({ left: direction * element.clientWidth * .82 })
  }

  return (
    <div className="rail-viewport rail-viewport--episodes">
      <div className="episode-row" ref={row}>
        {episodes.map((episode) => (
          <EpisodeCard key={episode.id} episode={episode}
            selected={episode.id === selectedId}
            watched={watchedEpisodes.has(progressKey(mediaId, episode))}
            onSelect={() => onSelect(episode)}
            onPlay={() => onPlay(episode)} />
        ))}
      </div>
      {overflow.previous && (
        <button type="button" className="rail-overflow rail-overflow--prev" aria-label="Previous episodes" onClick={() => scroll(-1)}>
          <ChevronLeft size={20} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
      {overflow.next && (
        <button type="button" className="rail-overflow rail-overflow--next" aria-label="Next episodes" onClick={() => scroll(1)}>
          <ChevronRight size={20} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

/** A card selects its episode for the hero; the play button on the still starts it straight away. */
function EpisodeCard({ episode, selected, watched, onSelect, onPlay }: {
  episode: Episode
  selected: boolean
  watched: boolean
  onSelect: () => void
  onPlay: () => void
}) {
  const date = episodeDate(episode.released)
  return (
    <div className="episode-card" data-episode={episode.id} data-selected={selected || undefined}>
      <button type="button" className="episode-select" aria-label={episode.title} aria-pressed={selected} onClick={onSelect}>
        <span className="episode-thumb">
          <Artwork url={episode.thumbnail} label={episode.title} lazy />
          {watched && <span className="episode-watched"><Check size={11} aria-hidden="true" /></span>}
        </span>
        <span className="episode-copy">
          <span className="episode-meta">{date ? `Episode ${episode.episode} · ${date}` : `Episode ${episode.episode}`}</span>
          <span className="episode-title">{episode.title}</span>
          {episode.overview && <span className="episode-overview">{episode.overview}</span>}
        </span>
      </button>
      <button type="button" className="episode-play" aria-label={`Play ${episode.title}`} onClick={onPlay}>
        <Play size={16} fill="currentColor" aria-hidden="true" />
      </button>
    </div>
  )
}

function Synopsis({ text, onMore }: { text: string; onMore: () => void }) {
  const copy = useRef<HTMLParagraphElement>(null)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const element = copy.current
    if (!element) return
    const measure = () => setClipped(element.scrollHeight > element.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text])

  return <>
    <p ref={copy} className="detail-synopsis">{text}</p>
    {clipped && <button type="button" className="about-more" onClick={onMore}>More</button>}
  </>
}

function OverviewSheet({ name, description, onClose }: { name: string; description: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = dialog.current
    openSheet(element)
    return () => element?.close()
  }, [])

  return (
    <dialog className="sheet overview-sheet" ref={dialog} aria-labelledby="overview-heading"
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="sheet-content">
        <div className="sheet-header">
          <div>
            <h2 id="overview-heading">Overview</h2>
            <p>{name}</p>
          </div>
          <button type="button" className="icon-button" aria-label="Close overview" onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <p className="overview-copy">{description}</p>
        <div className="overview-actions">
          <button type="button" className="control" onClick={onClose}>Close</button>
        </div>
      </div>
    </dialog>
  )
}

type Person = { name: string; role: 'Director' | 'Cast' }

function castAndCrew(detail: MetaDetail): Person[] {
  const seen = new Set<string>()
  const people: Person[] = []
  for (const [names, role] of [[detail.director, 'Director'], [detail.cast, 'Cast']] as const) {
    for (const raw of names) {
      const name = raw.trim()
      if (!name || seen.has(name)) continue
      seen.add(name)
      people.push({ name, role })
    }
  }
  return people
}

function initials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('')
}

function episodeDate(released: string | null): string | undefined {
  if (!released) return undefined
  const date = new Date(released)
  if (Number.isNaN(date.getTime())) return undefined
  return date.toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric' })
}

function imdbTitleUrl(id: string): string {
  return `https://www.imdb.com/title/${encodeURIComponent(id)}/`
}

function imdbCreditsUrl(id: string): string {
  return `${imdbTitleUrl(id)}fullcredits`
}

function openLink(url: string) {
  void native.links.open(url)
}
