import { RefreshCw } from 'lucide-react'
import type { LibrarySnapshot } from '../../core/library/libraryStore'
import { continueFraction, continueKey } from '../../core/library/stremioLibrary'
import type { ContinueItem, MediaItem } from '../../core/library/stremioLibrary'
import type { MetaPreview } from '../../core/models/stremio'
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
  connected: boolean
  syncing: boolean
  error?: string
  onSignIn: () => void
  onSync: () => void
  onOpen: (title: MetaPreview) => void
  onResume: (entry: ContinueItem) => void
}

export function Library({ snapshot, connected, syncing, error, onSignIn, onSync, onOpen, onResume }: LibraryProps) {
  const { library, continueWatching } = snapshot
  const hasTitles = library.length > 0 || continueWatching.rail.length > 0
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
      {continueWatching.rail.length > 0 && (
        <section className="library-section" aria-labelledby="continue-title">
          <h2 id="continue-title">Continue watching</h2>
          <div className="poster-grid library-grid">
            {continueWatching.rail.map((entry) => (
              <button type="button" className="poster" aria-label={`Resume ${entry.item.name}`} key={continueKey(entry)}
                onClick={() => onResume(entry)}>
                <span className="poster-image">
                  <Artwork url={entry.item.poster} lazy />
                  <span className="library-progress" aria-hidden="true"><span style={{ width: `${continueFraction(entry) * 100}%` }} /></span>
                </span>
                <span className="poster-copy">
                  <span className="poster-name">{entry.item.name}</span>
                  {entry.episode && <span className="title-facts">S{entry.episode.season} E{entry.episode.episode}</span>}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
      {library.length > 0 && (
        <section className="library-section" aria-labelledby="saved-title">
          <h2 id="saved-title">Saved titles</h2>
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
