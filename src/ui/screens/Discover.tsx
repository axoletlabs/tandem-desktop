import { ArrowLeft, ArrowRight } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { MetaPreview } from '../../core/models/stremio'
import { trendingTitles } from '../../core/stremio/catalogRepository'
import type { CatalogRail, TypeFilter } from '../../core/stremio/catalogRepository'
import { Feedback } from '../components/Feedback'
import { Poster } from '../components/Poster'

export type RailState =
  | { status: 'loading' }
  | { status: 'ready'; items: MetaPreview[] }
  | { status: 'error' }

export function Discover({ rails, states, filter, onOpen, retry }: {
  rails: readonly CatalogRail[]
  states: Readonly<Record<string, RailState>>
  filter: TypeFilter
  onOpen: (title: MetaPreview) => void
  retry: (rail?: CatalogRail) => void
}) {
  const visible = rails.filter(({ type }) => filter === 'all' || type === filter)
  const popular = (id: string) => {
    const rail = states[id]
    return rail?.status === 'ready' ? rail.items : []
  }
  const trending = filter === 'all' ? trendingTitles(popular('popular-movies'), popular('popular-series')) : []
  const hasTitles = visible.some(({ id }) => {
    const rail = states[id]
    return rail?.status === 'ready' && rail.items.length > 0
  })
  const waiting = visible.some(({ id }) => !states[id] || states[id].status === 'loading')
  const failed = visible.some(({ id }) => states[id]?.status === 'error')

  return (
    <section className="screen discover" aria-labelledby="discover-title">
      <h1 id="discover-title">Discover</h1>
      {!hasTitles && !waiting && (failed
        ? <Feedback title="Catalogs could not load" message="Check your connection and try again." kind="error" action={{ label: 'Retry catalogs', run: () => retry() }} />
        : <Feedback title="No titles to show" message="Your installed addons returned no titles." />)}
      {trending.length > 0 && (
        <TitleRail id="trending" label="Trending now" items={trending} spotlight onOpen={onOpen} eager />
      )}
      {!trending.length && waiting && filter === 'all' && (
        <TitleRail id="trending" label="Trending now" onOpen={onOpen} spotlight />
      )}
      {(hasTitles || waiting) && visible.map((rail, index) => {
        const state = states[rail.id]
        if (state?.status === 'ready' && !state.items.length) return null
        return (
          <TitleRail key={rail.id} id={rail.id} label={rail.label} items={state?.status === 'ready' ? state.items : undefined}
            onOpen={onOpen} eager={index < 2}
            retry={state?.status === 'error' ? () => retry(rail) : undefined} />
        )
      })}
    </section>
  )
}

function TitleRail({ id, label, items, onOpen, retry, spotlight = false, eager = false }: {
  id: string
  label: string
  items?: MetaPreview[]
  onOpen: (title: MetaPreview) => void
  retry?: () => void
  spotlight?: boolean
  eager?: boolean
}) {
  const row = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState({ previous: false, next: false })

  useLayoutEffect(() => {
    const element = row.current
    if (!element) return
    const updateButtons = () => {
      const { scrollLeft, scrollWidth, clientWidth } = element
      const previous = scrollLeft > 2
      const next = scrollLeft + clientWidth < scrollWidth - 2
      setOverflow((current) => current.previous === previous && current.next === next ? current : { previous, next })
    }
    const observer = new ResizeObserver(updateButtons)
    observer.observe(element)
    element.addEventListener('scroll', updateButtons, { passive: true })
    updateButtons()
    return () => {
      observer.disconnect()
      element.removeEventListener('scroll', updateButtons)
    }
  }, [items])

  function scroll(direction: number) {
    const element = row.current
    if (!element) return
    element.scrollBy({ left: direction * element.clientWidth * .86 })
  }

  return (
    <section className="rail" aria-labelledby={`rail-${id}`}>
      <div className="rail-heading">
        <h2 id={`rail-${id}`}>{label}</h2>
        {items && (overflow.previous || overflow.next) && (
          <div className="rail-actions">
            <button className="icon-button" aria-label={`Previous ${label.toLowerCase()} titles`}
              disabled={!overflow.previous} onClick={() => scroll(-1)}><ArrowLeft size={17} aria-hidden="true" /></button>
            <button className="icon-button" aria-label={`Next ${label.toLowerCase()} titles`}
              disabled={!overflow.next} onClick={() => scroll(1)}><ArrowRight size={17} aria-hidden="true" /></button>
          </div>
        )}
      </div>
      {retry ? (
        <div className="rail-error">
          <span>This catalog could not load</span>
          <button className="control" onClick={retry}>Retry</button>
        </div>
      ) : items ? (
        <div className="poster-row" ref={row}>
          {items.map((title, index) => (
            <Poster title={title} key={`${title.type}|${title.id}`} onOpen={onOpen}
              spotlight={spotlight && index === 0} lazy={!eager || index > 6} />
          ))}
        </div>
      ) : (
        <div className="poster-row" role="status" aria-label={`Loading ${label.toLowerCase()}`}>
          {Array.from({ length: spotlight ? 6 : 7 }, (_, index) => (
            <div className={`poster skeleton${spotlight && index === 0 ? ' poster--spotlight' : ''}`} key={index}>
              <span className="poster-image" />
              <span className="skeleton-line" />
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
