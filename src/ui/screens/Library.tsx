import { ArrowUpDown, Bookmark, Check, Cloud, RefreshCw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { LibrarySnapshot } from '../../core/library/libraryStore'
import { continueFraction, continueKey } from '../../core/library/stremioLibrary'
import type { ContinueItem, MediaItem } from '../../core/library/stremioLibrary'
import type { MetaPreview } from '../../core/models/stremio'
import type { LibrarySection } from '../route'
import { Artwork } from '../components/Artwork'
import { Feedback } from '../components/Feedback'
import { Poster } from '../components/Poster'
import { emptyFilterMessage, filterAndSortLibrary, isLibraryItemWatched, librarySubtitle } from './libraryHelpers'
import type { LibraryFilter, LibrarySort } from './libraryHelpers'
import './collection.css'

export function libraryPreview(item: MediaItem): MetaPreview {
  return {
    id: item.id, name: item.name, type: item.type, poster: item.poster, background: null, description: null,
    releaseInfo: null, imdbRating: null, runtime: null, genres: [], trailer: null,
  }
}

interface LibraryProps {
  snapshot: LibrarySnapshot
  section?: LibrarySection
  connected: boolean
  syncing: boolean
  error?: string
  onSignIn: () => void
  onSync: () => void
  onOpen: (title: MetaPreview) => void
  onResume: (entry: ContinueItem) => void
  onRemove: (item: MediaItem) => void
  onBrowseDiscover?: () => void
  onSectionChange?: (section: LibrarySection) => void
}

/** The sidebar sections map onto filters; Recent is the stored order, so it filters like All. */
const sectionFilters: Record<LibrarySection, LibraryFilter> = {
  all: 'all',
  recent: 'all',
  movies: 'movies',
  series: 'series',
}

const segments: ReadonlyArray<{ value: LibraryFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'movies', label: 'Movies' },
  { value: 'series', label: 'TV shows' },
  { value: 'watched', label: 'Watched' },
]

/**
 * The Library screen: the shelf, its source, and the filters in one scroll. The Android build
 * shows this as a sheet; on the desktop it is a page on the same rail as Discover, with the
 * sidebar sections kept in step through [onSectionChange].
 */
export function Library({
  snapshot, section = 'all', connected, syncing, error,
  onSignIn, onSync, onOpen, onResume, onRemove, onBrowseDiscover, onSectionChange,
}: LibraryProps) {
  const [sort, setSort] = useState<LibrarySort>('recent')
  // Watched is a local filter on top of the current section, never a route of its own.
  const [watchedSection, setWatchedSection] = useState<LibrarySection>()
  const activeFilter: LibraryFilter = watchedSection === section ? 'watched' : sectionFilters[section]

  const visible = filterAndSortLibrary(snapshot.library, snapshot.watched, activeFilter, sort)
  const continueRail = activeFilter === 'watched'
    ? []
    : snapshot.continueWatching.rail.filter((entry) => {
      if (activeFilter === 'movies') return entry.item.type !== 'series'
      if (activeFilter === 'series') return entry.item.type === 'series'
      return true
    })

  const hasAnyShelfItems = snapshot.library.length > 0 || snapshot.continueWatching.rail.length > 0
  // The empty shelf is a page of its own: nothing else fills the rail under the header.
  const emptyShelf = !error && !hasAnyShelfItems
  const countLabel = visible.length === snapshot.library.length
    ? `${visible.length} ${visible.length === 1 ? 'title' : 'titles'}`
    : `${visible.length} of ${snapshot.library.length}`
  const savedHeading = activeFilter === 'watched'
    ? 'Watched'
    : section === 'recent'
      ? 'Recently added'
      : activeFilter === 'movies'
        ? 'Movies'
        : activeFilter === 'series' ? 'TV shows' : 'Saved titles'

  function pickFilter(filter: LibraryFilter) {
    if (filter === 'watched') {
      setWatchedSection(section)
      return
    }
    setWatchedSection(undefined)
    onSectionChange?.(filter)
  }

  function showAll() {
    setWatchedSection(undefined)
    onSectionChange?.('all')
  }

  return (
    <section className={`screen screen--full collection-page${emptyShelf ? ' library-page--empty' : ''}`}
      aria-labelledby="library-title">
      <div className="library-content">
        <header className="library-header">
          <div>
            <h1 id="library-title">Library</h1>
            <p className="library-subtitle">{librarySubtitle(snapshot.library, connected)}</p>
          </div>
          {connected
            ? <button className={emptyShelf ? 'control' : 'control control--primary'} type="button" onClick={onSync} disabled={syncing}>
                <RefreshCw size={16} aria-hidden="true" />{syncing ? 'Syncing…' : 'Sync library'}
              </button>
            : <button className={emptyShelf ? 'control' : 'control control--primary'} type="button" onClick={onSignIn}>Sign in to Stremio</button>}
        </header>

        <div className="library-source">
          <span className="library-source-icon" aria-hidden="true">
            {connected ? <Cloud size={17} strokeWidth={1.8} /> : <Bookmark size={17} strokeWidth={1.8} />}
          </span>
          <div className="library-source-copy">
            <span className="library-source-title">{connected ? 'Stremio account' : 'This device only'}</span>
            <span className="library-source-note">
              {connected ? 'Changes sync to every Stremio app.' : 'Saved on this device. Sign in to sync with Stremio.'}
            </span>
          </div>
          {connected && (
            <button className="library-source-action" type="button" onClick={onSignIn}>Account</button>
          )}
        </div>

        {hasAnyShelfItems && (
          <div className="library-controls">
            <div className="library-segments" role="group" aria-label="Filter library">
              {segments.map(({ value, label }) => (
                <button key={value} type="button" aria-pressed={activeFilter === value} onClick={() => pickFilter(value)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="library-controls-side">
              <span className="library-count">{countLabel}</span>
              <button
                className="library-sort"
                type="button"
                aria-label={sort === 'recent' ? 'Sort by title' : 'Sort by recent'}
                onClick={() => setSort(sort === 'recent' ? 'title' : 'recent')}
              >
                <ArrowUpDown size={15} aria-hidden="true" />
                <span>{sort === 'recent' ? 'Recent' : 'A–Z'}</span>
              </button>
            </div>
          </div>
        )}

        {error && (hasAnyShelfItems
          ? <p className="collection-error library-error" role="alert">{error}</p>
          : <Feedback kind="error" title={error} />)}

        {continueRail.length > 0 && (
          <section className="library-section" aria-labelledby="continue-title">
            <h2 id="continue-title">Continue watching</h2>
            <div className="poster-grid library-grid">
              {continueRail.map((entry) => (
                <button type="button" className="poster" aria-label={`Resume ${entry.item.name}`} key={continueKey(entry)}
                  onClick={() => onResume(entry)}>
                  <span className="poster-image">
                    <Artwork url={entry.item.poster} lazy />
                    <span className="poster-progress" aria-hidden="true">
                      <span style={{ width: `${continueFraction(entry) * 100}%` }} />
                    </span>
                  </span>
                  <span className="poster-copy">
                    <span className="poster-name">{entry.item.name}</span>
                    <span className="title-facts">
                      <span>
                        {entry.episode
                          ? `S${entry.episode.season} E${entry.episode.episode}`
                          : entry.item.type === 'movie' ? 'Movie' : 'Series'}
                      </span>
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        {visible.length > 0 && (
          <section className="library-section" aria-labelledby="saved-title">
            <h2 id="saved-title">{savedHeading}</h2>
            <div className="poster-grid library-grid">
              {visible.map((item) => (
                <div className="library-card" key={item.id}>
                  <Poster title={libraryPreview(item)} onOpen={onOpen} lazy />
                  <div className="library-card-overlay">
                    {isLibraryItemWatched(item, snapshot.watched) && (
                      <span className="library-watched" aria-hidden="true">
                        <Check size={13} strokeWidth={2.4} />
                      </span>
                    )}
                    <button
                      className="library-remove"
                      type="button"
                      aria-label={`Remove ${item.name} from library`}
                      onClick={() => onRemove(item)}
                    >
                      <Trash2 size={14} strokeWidth={1.8} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {emptyShelf && (
          <div className="library-empty">
            <Feedback
              title={syncing ? 'Loading your library' : 'Your library is empty'}
              message={syncing
                ? undefined
                : connected
                  ? 'Nothing on your Stremio library yet. Save a title from its details page or sync.'
                  : 'Save a movie or series from its details page.'}
              action={!syncing && onBrowseDiscover ? { label: 'Browse Discover', run: onBrowseDiscover } : undefined}
            />
          </div>
        )}

        {!error && snapshot.library.length > 0 && visible.length === 0 && (
          <Feedback title={emptyFilterMessage(activeFilter)} action={{ label: 'Show all', run: showAll }} />
        )}
      </div>
    </section>
  )
}
