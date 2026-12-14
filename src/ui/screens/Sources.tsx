import { Check, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { MediaType, StreamSource } from '../../core/models/stremio'
import { webStreamUnavailableReason } from '../../core/playback/source'
import type { SourceEntry } from '../../core/sources/sourceRanking'
import type { CatalogRepository } from '../../core/stremio/catalogRepository'
import { native } from '../../native'
import { computerOfflineMessage, computerUnavailableMessage } from '../../native/computer'
import { mark } from '../../native/timing'
import { capabilitiesOf } from '../../native/types'
import { Feedback } from '../components/Feedback'
import { computerBadge, useTorrentsAvailable } from '../useTorrentsAvailable'
import {
  NO_FILTER, buildChips, formatCount, isChipSelected, matchesFilter, selectChip, shouldShowFilterRow,
} from './sourceFilter'
import type { SourceFilter } from './sourceFilter'
import './sources.css'
import { openSheet } from '../components/sheet'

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
  const [filter, setFilter] = useState<SourceFilter>(NO_FILTER)

  useEffect(() => {
    const element = dialog.current
    mark('sources-open')
    openSheet(element)
    return () => element?.close()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void repository.sources(type, id, controller.signal, attempt > 0).then(
      (entries) => {
        if (controller.signal.aborted) return
        mark('sources-ready')
        setState({ status: 'ready', entries })
      },
      () => { if (!controller.signal.aborted) setState({ status: 'error' }) },
    )
    return () => controller.abort()
  }, [repository, type, id, attempt])

  function choose(entry: SourceEntry) {
    mark('source-chosen')
    setSelectedKey(entry.key)
    setSelectionError(onSelectSource?.(entry.source) || undefined)
  }

  const caps = capabilitiesOf(native)
  const torrents = useTorrentsAvailable()
  const webPolicy = { torrents, allowHeaderHls: caps.mse ?? !caps.nativeHls }
  const entries = state.status === 'ready' ? state.entries : []
  const playableCount = torrents
    ? entries.length
    : entries.filter((entry) => !webStreamUnavailableReason(entry.source, webPolicy)).length
  const allTorrents = entries.length > 0 && entries.every((entry) => !entry.source.url && Boolean(entry.source.infoHash))
  const chips = buildChips(entries.map((entry) => entry.info))
  const visible = entries.filter((entry) => matchesFilter(entry.info, filter))

  return (
    <dialog className="sheet sources-sheet" ref={dialog} aria-labelledby="sources-heading"
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="sheet-content">
        <div className="sheet-header">
          <div>
            <h2 id="sources-heading">Sources</h2>
            <p>{title}</p>
          </div>
          <button type="button" className="icon-button" aria-label="Close sources" onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        {selectionError && <p className="source-note source-note--error" role="alert">{selectionError}</p>}
        {state.status === 'ready' && entries.length > 0 && !torrents && playableCount === 0 && (
          <p className="source-banner" role="status">
            {allTorrents
              ? native.computer
                ? 'Only torrent sources were found. Pair this phone with your computer to play them, under Settings.'
                : 'Only torrent sources were found. Add a direct or debrid addon, or open Tandem on Windows or Android.'
              : 'No source here can play in this browser. Try another addon or open Tandem on Windows or Android.'}
          </p>
        )}
        {state.status === 'loading' && <p className="screen-status" role="status">Finding sources…</p>}
        {state.status === 'error' && <Feedback title="Sources could not load" message="Check your connection and try again."
          kind="error" action={{ label: 'Retry sources', run: () => {
            setState({ status: 'loading' })
            setAttempt((value) => value + 1)
          } }} />}
        {state.status === 'ready' && (entries.length > 0
          ? <>
              {shouldShowFilterRow(chips) && (
                <div className="source-filters" role="group" aria-label="Filter sources">
                  {chips.map((chip) => (
                    <button key={`${chip.kind}|${chip.label}`} type="button" className="source-filter"
                      aria-pressed={isChipSelected(filter, chip)} onClick={() => setFilter(selectChip(filter, chip))}>
                      {chip.label}
                    </button>
                  ))}
                </div>
              )}
              {visible.length === 0
                ? <p className="source-empty">No source matches these filters.</p>
                : <ul className="source-list">
                    {visible.map((entry) => {
                      const selected = selectedKey === entry.key
                      const unavailableReason = torrents
                        ? undefined
                        : webStreamUnavailableReason(entry.source, webPolicy)
                      const disabled = Boolean(unavailableReason)
                      const cachedDirect = !disabled && Boolean(entry.source.url) && entry.source.behaviorHints?.cached === true
                      return (
                        <li key={entry.key}>
                          <button type="button" className={`source-row${disabled ? ' source-row--unavailable' : ''}`}
                            aria-pressed={selected} aria-disabled={disabled || undefined}
                            onClick={() => {
                              if (unavailableReason) {
                                // A torrent on a page the computer served: say how to pair, or that it went away.
                                const computer = native.computer
                                const torrent = !entry.source.url && Boolean(entry.source.infoHash)
                                setSelectionError(computer && torrent
                                  ? (computer.getState().phase === 'offline' ? computerOfflineMessage : computerUnavailableMessage)
                                  : unavailableReason)
                                return
                              }
                              choose(entry)
                            }}>
                            <span className="source-info">
                              <span className="source-top">
                                <span className="source-heading">{releaseHeading(entry)}</span>
                                <span className="source-size">{entry.info.size ?? '—'}</span>
                              </span>
                              <span className="source-badges">
                                {entry.info.quality && <span className="source-badge source-badge--quality">{entry.info.quality}</span>}
                                {cachedDirect && <span className="source-badge source-badge--cached">Cached</span>}
                                {disabled && (
                                  <span className="source-badge source-badge--unavailable">
                                    {computerBadge(entry.source) ?? 'Needs desktop app'}
                                  </span>
                                )}
                                {entry.info.vision && <span className="source-badge">{entry.info.vision}</span>}
                                {entry.info.languages.slice(0, 2).map((language) => (
                                  <span className="source-badge" key={language}>{language}</span>
                                ))}
                                {entry.info.seeders !== undefined && (
                                  <span className="source-seeds">{formatCount(entry.info.seeders)} seeds</span>
                                )}
                              </span>
                              <span className="source-detail">{releaseDetail(entry)}</span>
                            </span>
                            {selected && !disabled && <Check className="source-check" size={16} aria-hidden="true" />}
                          </button>
                        </li>
                      )
                    })}
                  </ul>}
            </>
          : <Feedback title="No sources found" message="Your addons have no sources for this title." />)}
      </div>
    </dialog>
  )
}

/** `title · year`, then the release detail, then the addon's first name line. */
function releaseHeading(entry: SourceEntry): string {
  const { info, source } = entry
  return [info.title, info.year].filter(Boolean).join(' · ')
    || info.detail
    || source.name.split('\n')[0]?.trim()
    || 'Unknown release'
}

/** audio · codec · source · provider, ending in how the source plays. */
function releaseDetail(entry: SourceEntry): string {
  const { info, source } = entry
  const parts = [info.audio, info.codec, info.source].filter((part): part is string => Boolean(part))
  const provider = info.provider ?? source.name.split('\n')[0]?.trim()
  if (provider && !parts.includes(provider)) parts.push(provider)
  parts.push(source.url ? 'Direct stream' : 'Torrent')
  return [...new Set(parts)].join(' · ')
}
