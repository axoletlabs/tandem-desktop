import { RefreshCw } from 'lucide-react'
import type { LibrarySnapshot } from '../../core/library/libraryStore'
import { continueFraction, continueKey } from '../../core/library/stremioLibrary'
import type { ContinueItem, MediaItem } from '../../core/library/stremioLibrary'
import type { MetaPreview } from '../../core/models/stremio'
import type { LibrarySection } from '../route'
import { Artwork } from '../components/Artwork'
import { Feedback } from '../components/Feedback'
import { Poster } from '../components/Poster'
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
}

function matchesSection(type: MediaItem['type'], section: LibrarySection): boolean {
  if (section === 'movies') return type === 'movie'
  if (section === 'series') return type === 'series'
  return true
}

export function Library({ snapshot, section = 'all', connected, syncing, error, onSignIn, onSync, onOpen, onResume }: LibraryProps) {
  const library = snapshot.library.filter((item) => matchesSection(item.type, section))
  const continueRail = snapshot.continueWatching.rail.filter((entry) => matchesSection(entry.item.type, section))
  const hasTitles = library.length > 0 || continueRail.length > 0
  const savedLabel = section === 'movies' ? 'Movies' : section === 'series' ? 'TV shows' : section === 'recent' ? 'Recently added' : 'Saved titles'
  return (
    <section className="screen rail-page collection-page" aria-labelledby="library-title">
      <div className="section-heading collection-heading">
        <h1 id="library-title">Library</h1>
        {connected
          ? <button className="control" type="button" onClick={onSync} disabled={syncing}>
              <RefreshCw size={16} aria-hidden="true" />{syncing ? 'Syncing…' : 'Sync library'}
            </button>
          : <button className="control" type="button" onClick={onSignIn}>Sign in to Stremio</button>}
      </div>
      {error && (hasTitles
        ? <p className="collection-error" role="alert">{error}</p>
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
                  <span className="library-progress" aria-hidden="true"><span style={{ width: `${continueFraction(entry) * 100}%` }} /></span>
                </span>
                <span className="poster-copy">
                  <span className="poster-name">{entry.item.name}</span>
                  {entry.episode && <span className="title-facts"><span>S{entry.episode.season} E{entry.episode.episode}</span></span>}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
      {library.length > 0 && (
        <section className="library-section" aria-labelledby="saved-title">
          <h2 id="saved-title">{savedLabel}</h2>
          <div className="poster-grid library-grid">
            {library.map((item) => <Poster key={item.id} title={libraryPreview(item)} onOpen={onOpen} lazy />)}
          </div>
        </section>
      )}
      {!hasTitles && !error && (
        <Feedback title={syncing ? 'Loading your library' : 'Your library is empty'}
          message={syncing ? undefined : 'Add a movie or series from its details page.'} />
      )}
    </section>
  )
}
