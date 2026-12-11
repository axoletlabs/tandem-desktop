import { Check, Link2, Magnet, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { MediaType, StreamSource } from '../../core/models/stremio'
import type { SourceEntry } from '../../core/sources/sourceRanking'
import type { CatalogRepository } from '../../core/stremio/catalogRepository'
import { Feedback } from '../components/Feedback'

type SourceState =
  | { status: 'loading' }
  | { status: 'ready'; entries: SourceEntry[] }
  | { status: 'error' }

export function Sources({ repository, type, id, title, onClose, onSelectSource }: {
  repository: CatalogRepository
  type: MediaType
  id: string
  title: string
  onClose: () => void
  onSelectSource?: (source: StreamSource) => string | void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [state, setState] = useState<SourceState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [selectedKey, setSelectedKey] = useState<string>()
  const [selectionError, setSelectionError] = useState<string>()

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

  function choose(entry: SourceEntry) {
    setSelectedKey(entry.key)
    setSelectionError(onSelectSource?.(entry.source) || undefined)
  }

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
        {selectionError && <p className="source-note" role="alert">{selectionError}</p>}
        {state.status === 'loading' && <p className="screen-status" role="status">Finding sources…</p>}
        {state.status === 'error' && <Feedback title="Sources could not load" message="Check your connection and try again."
          kind="error" action={{ label: 'Retry sources', run: () => {
            setState({ status: 'loading' })
            setAttempt((value) => value + 1)
          } }} />}
        {state.status === 'ready' && (state.entries.length > 0
          ? <>
              <p className="source-note">Direct streams first, then cached torrents, seed count, quality and size</p>
              <ul className="source-list">
                {state.entries.map((entry) => {
                  const { key, info, source } = entry
                  const selected = selectedKey === key
                  return (
                    <li key={key}>
                      <button type="button" className="source-row" aria-pressed={selected} onClick={() => choose(entry)}>
                        {source.url ? <Link2 size={18} aria-hidden="true" /> : <Magnet size={18} aria-hidden="true" />}
                        <span className="source-info">
                          <strong>{info.title}</strong>
                          <span>{[source.name.split('\n')[0], source.url ? 'Direct stream' : 'Torrent',
                            info.quality, info.size, info.seeders === undefined ? undefined : `${info.seeders} seeds`]
                            .filter(Boolean).join(' · ')}</span>
                        </span>
                        {selected && <Check className="source-check" size={16} aria-hidden="true" />}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </>
          : <Feedback title="No sources found" message="Your addons have no sources for this title." />)}
      </div>
    </dialog>
  )
}
