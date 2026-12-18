import { Check, ChevronRight, SlidersHorizontal, X } from 'lucide-react'
import { useEffect, useId, useRef } from 'react'
import type { VideoTrack } from '../../core/playback/video'
import { trackLabel } from './trackLabel'
import './player.css'
import { openSheet } from '../components/sheet'

export interface TrackSheetProps {
  kind: 'audio' | 'subtitle'
  tracks: VideoTrack[]
  nativeHls?: boolean
  onSelect: (id: string | null) => void
  onClose: () => void
  appearanceSummary?: string
  onAppearance?: () => void
}

interface Row {
  id: string | null
  label: string
  detail?: string
  selected: boolean
  /** The player is still loading this external track. */
  loading: boolean
}

export function TrackSheet({ kind, tracks, nativeHls, onSelect, onClose, onAppearance, appearanceSummary }: TrackSheetProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const kindTracks = tracks.filter((track) => track.kind === kind)
  const rows: Row[] = kind === 'subtitle'
    ? [
        { id: null, label: 'Off', detail: 'No subtitles', selected: !kindTracks.some((track) => track.selected), loading: false },
        ...kindTracks.map(toRow),
      ]
    : kindTracks.map(toRow)

  useEffect(() => {
    const element = dialog.current
    openSheet(element)
    return () => element?.close()
  }, [])

  return (
    <dialog
      className="sheet player-sheet"
      ref={dialog}
      aria-labelledby={heading}
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div className="player-sheet-inner">
        <div className="player-sheet-head">
          <h2 id={heading}>{kind === 'audio' ? 'Audio tracks' : 'Subtitles'}</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        {kind === 'subtitle' && onAppearance && (
          <div className="track-action">
            <button type="button" className="track-row" aria-label="Subtitle appearance" onClick={onAppearance}>
              <SlidersHorizontal className="track-leading" size={18} aria-hidden="true" />
              <span className="track-copy">
                <span className="track-label">Subtitle appearance</span>
                <span className="track-detail">{appearanceSummary}</span>
              </span>
              <ChevronRight className="track-chevron" size={18} aria-hidden="true" />
            </button>
          </div>
        )}
        <div className="player-sheet-body">
          {rows.length === 0
            ? <p className="player-empty">This stream reports no audio tracks.</p>
            : (
              <ul className="track-list" aria-label={kind === 'audio' ? 'Audio tracks' : 'Subtitle tracks'}>
                {rows.map((row) => (
                  <li key={row.id ?? 'off'}>
                    <button
                      type="button"
                      className="track-row"
                      aria-pressed={row.selected}
                      aria-busy={row.loading || undefined}
                      onClick={() => onSelect(row.id)}
                    >
                      <span className="track-copy">
                        <span className="track-label">{row.label}</span>
                        {row.detail && <span className="track-detail">{row.detail}</span>}
                      </span>
                      {row.loading && <span className="track-loading" aria-hidden="true" />}
                      {row.selected && <Check className="track-check" size={18} aria-hidden="true" />}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          {kind === 'subtitle' && nativeHls && (
            <p className="player-empty">Embedded HLS captions and audio tracks can be switched in the system player.</p>
          )}
        </div>
      </div>
    </dialog>
  )
}

/** A subtitle that could not load says so in place of its language, and stays a pick that tries again. */
function toRow(track: VideoTrack): Row {
  const { label, detail } = trackLabel(track.label, track.language)
  return { id: track.id, selected: track.selected, label, detail: track.error ?? detail, loading: track.loading === true }
}
