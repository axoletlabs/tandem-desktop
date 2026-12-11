import { Link2, Magnet, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { MediaType } from '../../core/models/stremio'
import type { SourceEntry } from '../../core/sources/sourceRanking'
import type { CatalogRepository } from '../../core/stremio/catalogRepository'
import { Feedback } from '../components/Feedback'

type SourceState =
  | { status: 'loading' }
  | { status: 'ready'; entries: SourceEntry[] }
  | { status: 'error' }

export function Sources({ repository, type, id, title, onClose }: {
  repository: CatalogRepository
  type: MediaType
  id: string
  title: string
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [state, setState] = useState<SourceState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void repository.sources(type, id, controller.signal).then(
      (entries) => { if (!controller.signal.aborted) setState({ status: 'ready', entries }) },
      () => { if (!controller.signal.aborted) setState({ status: 'error' }) },
    )
    return () => controller.abort()
  }, [repository, type, id, attempt])

  return (
    <dialog className="sheet" ref={dialog} aria-labelledby="sources-heading"
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="sheet-content">
        <div className="sheet-header">
          <div>
            <h2 id="sources-heading">Sources</h2>
            <p>{title}</p>
          </div>
          <button type="button" className="icon-button" aria-label="Close sources" onClick={onClose}><X size={20} aria-hidden="true" /></button>
        </div>
        {state.status === 'loading' && <p className="screen-status" role="status">Finding sources…</p>}
        {state.status === 'error' && <Feedback title="Sources could not load" message="Check your connection and try again."
          kind="error" action={{ label: 'Retry sources', run: () => {
            setState({ status: 'loading' })
            setAttempt((value) => value + 1)
          } }} />}
        {state.status === 'ready' && (state.entries.length > 0
          ? <ul className="source-list">
              {state.entries.map(({ key, info, source }) => (
                <li key={key}>
                  {source.url ? <Link2 size={18} aria-hidden="true" /> : <Magnet size={18} aria-hidden="true" />}
                  <span className="source-info">
                    <strong>{info.title}</strong>
                    <span>{[source.name.split('\n')[0], source.url ? 'Direct stream' : 'Torrent',
                      info.quality, info.size, info.seeders === undefined ? undefined : `${info.seeders} seeds`]
                      .filter(Boolean).join(' · ')}</span>
                  </span>
                </li>
              ))}
            </ul>
          : <Feedback title="No sources found" message="Your addons have no sources for this title." />)}
      </div>
    </dialog>
  )
}
