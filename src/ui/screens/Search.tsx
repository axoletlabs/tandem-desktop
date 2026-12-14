import { Search as SearchIcon, X } from 'lucide-react'
import type { RefObject } from 'react'
import type { MetaPreview } from '../../core/models/stremio'
import type { TypeFilter as Filter } from '../../core/stremio/catalogRepository'
import { Feedback } from '../components/Feedback'
import { Poster } from '../components/Poster'
import { TypeFilter } from '../components/TypeFilter'
import './search.css'

export function Search({
  query, rawQuery, onQueryChange, inputRef, filter, onFilterChange, items, busy, error, onOpen, onRetry,
}: {
  query: string
  rawQuery?: string
  onQueryChange?: (value: string) => void
  inputRef?: RefObject<HTMLInputElement | null>
  filter: Filter
  onFilterChange: (filter: Filter) => void
  items: MetaPreview[]
  busy: boolean
  error: boolean
  onOpen: (title: MetaPreview) => void
  onRetry: () => void
}) {
  const inputValue = rawQuery ?? query

  return (
    <section className="screen screen--full search-screen" aria-labelledby="search-title">
      <header className="page-header">
        <h1 id="search-title">Search</h1>
        <TypeFilter value={filter} onChange={onFilterChange} />
      </header>
      {onQueryChange && (
        <div className="mobile-search-bar" role="search">
          <div className="search-field">
            <SearchIcon size={17} strokeWidth={1.8} aria-hidden="true" />
            <input
              ref={inputRef}
              type="search"
              enterKeyHint="search"
              autoCorrect="off"
              aria-label="Search movies and series"
              placeholder="Movies, TV shows"
              value={inputValue}
              onChange={(event) => onQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && inputValue) onQueryChange('')
              }}
            />
            {inputValue && (
              <button
                type="button"
                className="search-field-clear"
                aria-label="Clear search"
                onClick={() => {
                  onQueryChange('')
                  inputRef?.current?.focus()
                }}
              >
                <X size={16} strokeWidth={1.8} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}
      {error && items.length > 0 && (
        <div className="search-warning" role="alert">
          <span>Search could not load. Showing titles from Discover.</span>
          <button type="button" className="control" onClick={onRetry}>Retry search</button>
        </div>
      )}
      {error && !items.length && <Feedback title="Search could not load" message="Check your connection and try again." kind="error"
        action={{ label: 'Retry search', run: onRetry }} />}
      {items.length > 0 && (
        <div className="poster-grid" aria-label="Search results">
          {items.map((title, index) => <Poster key={`${title.type}|${title.id}`} title={title} onOpen={onOpen} priority={index < 7} lazy={index >= 14} />)}
        </div>
      )}
      {busy && !items.length && <p className="screen-status" role="status">Searching…</p>}
      {!busy && !error && !items.length && (query.length >= 2
        ? <Feedback title="No results" message={`No titles matched “${query}”. Try a different name or change the title filter.`} kind="search" />
        : <Feedback title="Enter a title" message="Use at least two characters to search." kind="search" />)}
    </section>
  )
}
