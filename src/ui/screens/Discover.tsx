import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { continueFraction, continueKey } from '../../core/library/stremioLibrary'
import type { ContinueItem, MediaItem } from '../../core/library/stremioLibrary'
import type { MetaPreview } from '../../core/models/stremio'
import { dedupeCatalogRails, trendingTitles } from '../../core/stremio/catalogRepository'
import type { CatalogRail, RailState, TypeFilter as Filter } from '../../core/stremio/catalogRepository'
import { Feedback } from '../components/Feedback'
import { Poster } from '../components/Poster'
import { TypeFilter } from '../components/TypeFilter'
import { libraryPreview } from './Library'

interface RailCard {
  key: string
  title: MetaPreview
  rank?: number
  progress?: number
  caption?: string
  label?: string
  onOpen: () => void
}

export function Discover({
  rails, states, filter, onFilterChange, continueWatching = [], library = [], onOpen, onResume, onOpenLibrary, onRefresh, retry,
}: {
  rails: readonly CatalogRail[]
  states: Readonly<Record<string, RailState>>
  filter: Filter
  onFilterChange: (filter: Filter) => void
  continueWatching?: readonly ContinueItem[]
  library?: readonly MediaItem[]
  onOpen: (title: MetaPreview) => void
  onResume?: (entry: ContinueItem) => void
  onOpenLibrary?: () => void
  onRefresh?: () => void
  retry: (rail?: CatalogRail) => void
}) {
  const visible = useMemo(() => rails.filter(({ type }) => filter === 'all' || type === filter), [rails, filter])
  // Trending interleaves the popular movie and series catalogs. Wait for both so posters never
  // reshuffle (and shift the rail) when the second catalog lands after the first. A catalog the
  // installed addons do not provide counts as settled.
  const trendingSettled = (['popular-movies', 'popular-series'] as const).every((id) => {
    if (!rails.some((rail) => rail.id === id)) return true
    const state = states[id]
    return state !== undefined && state.status !== 'loading'
  })
  const trending = useMemo(() => {
    if (filter !== 'all' || !trendingSettled) return []
    const movies = states['popular-movies']?.status === 'ready' ? states['popular-movies'].items : []
    const series = states['popular-series']?.status === 'ready' ? states['popular-series'].items : []
    return trendingTitles(movies, series)
  }, [filter, states, trendingSettled])

  const trendingReady = trending.length > 0
  const deduped = useMemo(() => {
    const ordered: Array<{ id: string; items?: readonly MetaPreview[] }> = []
    if (filter === 'all') {
      if (trending.length > 0) {
        ordered.push({ id: 'trending', items: trending })
      } else if (!trendingSettled) {
        // Trending always claims the first five titles of each popular catalog. Reserve those
        // slots now so the popular rails never reshuffle when the second catalog lands.
        const movies = states['popular-movies']?.status === 'ready' ? states['popular-movies'].items : []
        const series = states['popular-series']?.status === 'ready' ? states['popular-series'].items : []
        ordered.push({ id: 'trending', items: trendingTitles(movies, series) })
      }
    }
    for (const rail of visible) {
      const state = states[rail.id]
      if (state?.status === 'ready') ordered.push({ id: rail.id, items: state.items })
    }
    return dedupeCatalogRails(ordered)
  }, [filter, trending, visible, states, trendingSettled])

  const continueCards = useMemo<RailCard[]>(() => {
    if (!onResume) return []
    return continueWatching
      .filter((entry) => filter === 'all' || entry.item.type === filter)
      .map((entry) => ({
        key: continueKey(entry),
        title: libraryPreview(entry.item),
        progress: continueFraction(entry),
        label: `Resume ${entry.item.name}`,
        caption: entry.episode
          ? `S${entry.episode.season} E${entry.episode.episode}`
          : entry.item.type === 'movie' ? 'Movie' : 'Series',
        onOpen: () => onResume(entry),
      }))
  }, [continueWatching, filter, onResume])

  const libraryCards = useMemo<RailCard[]>(() => {
    return library
      .filter((item) => filter === 'all' || item.type === filter)
      .map((item) => {
        const preview = libraryPreview(item)
        return {
          key: `library|${item.type}|${item.id}`,
          title: preview,
          onOpen: () => onOpen(preview),
        }
      })
  }, [library, filter, onOpen])

  const trendingItems = trendingReady ? (deduped.get('trending') ?? []) : []
  const hasTitles = visible.some(({ id }) => {
    const rail = states[id]
    return rail?.status === 'ready' && rail.items.length > 0
  })
  const waiting = visible.some(({ id }) => !states[id] || states[id].status === 'loading')
  const stale = visible.some(({ id }) => {
    const rail = states[id]
    return rail?.status === 'ready' && rail.stale
  })
  const failed = visible.some(({ id }) => states[id]?.status === 'error')

  return (
    <section className="screen screen--full discover" aria-labelledby="discover-title">
      <header className="page-header">
        <h1 id="discover-title">Discover</h1>
        {stale && <span className="catalog-note" role="status">Showing saved results for unavailable catalogs</span>}
        <div className="discover-header-actions">
          {onRefresh && (
            <button type="button" className="icon-button discover-refresh" aria-label="Refresh catalogs" onClick={onRefresh}>
              <RefreshCw size={16} aria-hidden="true" />
            </button>
          )}
          <TypeFilter value={filter} onChange={onFilterChange} />
        </div>
      </header>

      {continueCards.length > 0 && (
        <CardRail id="continue-watching" label="Continue watching" cards={continueCards} eager />
      )}

      {libraryCards.length > 0 && (
        <CardRail id="your-library" label="Your library" cards={libraryCards} onHeadingClick={onOpenLibrary} />
      )}

      {!hasTitles && !waiting && (failed
        ? <Feedback title="Catalogs could not load" message="Check your connection and try again." kind="error" action={{ label: 'Retry catalogs', run: () => retry() }} />
        : <Feedback title="No titles to show" message="Your installed addons returned no titles." />)}

      {trendingItems.length > 0 && (
        <CardRail
          id="trending"
          label="Trending now"
          cards={trendingItems.map((title, index) => ({
            key: `${title.type}|${title.id}`,
            title,
            rank: index + 1,
            onOpen: () => onOpen(title),
          }))}
          eager
        />
      )}

      {!trendingItems.length && filter === 'all' && !trendingSettled && (
        <CardRail id="trending" label="Trending now" />
      )}

      {(hasTitles || waiting) && visible.map((rail, index) => {
        const state = states[rail.id]
        if (state?.status === 'ready') {
          const items = deduped.get(rail.id) ?? []
          if (!items.length) return null
          return (
            <CardRail
              key={rail.id}
              id={rail.id}
              label={rail.label}
              cards={items.map((title) => ({
                key: `${title.type}|${title.id}`,
                title,
                onOpen: () => onOpen(title),
              }))}
              eager={index < 2}
            />
          )
        }
        return (
          <CardRail
            key={rail.id}
            id={rail.id}
            label={rail.label}
            retry={state?.status === 'error' ? () => retry(rail) : undefined}
          />
        )
      })}
    </section>
  )
}

function CardRail({ id, label, cards, retry, eager = false, onHeadingClick }: {
  id: string
  label: string
  cards?: readonly RailCard[]
  retry?: () => void
  eager?: boolean
  onHeadingClick?: () => void
}) {
  const row = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState({ previous: false, next: false })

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
  }, [cards])

  function scroll(direction: number) {
    const element = row.current
    if (!element) return
    element.scrollBy({ left: direction * element.clientWidth * .82 })
  }

  return (
    <section className="rail" aria-labelledby={`rail-${id}`}>
      <div className="rail-heading">
        {onHeadingClick ? (
          <button type="button" className="rail-heading-link" onClick={onHeadingClick}>
            <h2 id={`rail-${id}`}>{label}</h2>
            <ChevronRight size={17} strokeWidth={2.2} aria-hidden="true" />
          </button>
        ) : (
          <div className="rail-heading-title">
            <h2 id={`rail-${id}`}>{label}</h2>
            <ChevronRight size={17} strokeWidth={2.2} aria-hidden="true" />
          </div>
        )}
      </div>
      {retry ? (
        <div className="rail-error">
          <span>This catalog could not load</span>
          <button type="button" className="control" onClick={retry}>Retry</button>
        </div>
      ) : cards ? (
        <div className="rail-viewport">
          <div className="poster-row" ref={row}>
            {cards.map((card, index) => (
              <Poster
                key={card.key}
                title={card.title}
                rank={card.rank}
                progress={card.progress}
                caption={card.caption}
                label={card.label}
                onOpen={card.onOpen}
                lazy={!eager || index > 8}
              />
            ))}
          </div>
          {overflow.previous && (
            <button
              type="button"
              className="rail-overflow rail-overflow--prev"
              aria-label={`Previous ${label.toLowerCase()} titles`}
              onClick={() => scroll(-1)}
            >
              <ChevronLeft size={20} strokeWidth={2} aria-hidden="true" />
            </button>
          )}
          {overflow.next && (
            <button
              type="button"
              className="rail-overflow rail-overflow--next"
              aria-label={`Next ${label.toLowerCase()} titles`}
              onClick={() => scroll(1)}
            >
              <ChevronRight size={20} strokeWidth={2} aria-hidden="true" />
            </button>
          )}
        </div>
      ) : (
        <div className="rail-viewport">
          <div className="poster-row" role="status" aria-label={`Loading ${label.toLowerCase()}`}>
            {Array.from({ length: 9 }, (_, index) => (
              <div className="poster skeleton" key={index}>
                <span className="poster-image" />
                <span className="poster-copy">
                  <span className="skeleton-line" />
                  <span className="skeleton-line skeleton-line--short" />
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
