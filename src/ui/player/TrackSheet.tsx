import { Check, ChevronRight, SlidersHorizontal, X } from 'lucide-react'
import { useEffect, useId, useRef } from 'react'
import type { VideoTrack } from '../../core/playback/video'
import './player.css'

export interface TrackSheetProps {
  kind: 'audio' | 'subtitle'
  tracks: VideoTrack[]
  onSelect: (id: string | null) => void
  onClose: () => void
  onAppearance?: () => void
}

interface Row {
  id: string | null
  label: string
  detail?: string
  selected: boolean
}

export function TrackSheet({ kind, tracks, onSelect, onClose, onAppearance }: TrackSheetProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const kindTracks = tracks.filter((track) => track.kind === kind)
  const rows: Row[] = kind === 'subtitle'
    ? [
        { id: null, label: 'Off', detail: 'No subtitles', selected: !kindTracks.some((track) => track.selected) },
        ...kindTracks.map(toRow),
      ]
    : kindTracks.map(toRow)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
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
            <button type="button" className="track-row" onClick={onAppearance}>
              <SlidersHorizontal className="track-leading" size={18} aria-hidden="true" />
              <span className="track-copy">
                <span className="track-label">Subtitle appearance</span>
              </span>
              <ChevronRight className="track-chevron" size={18} aria-hidden="true" />
            </button>
          </div>
        )}
        <div className="player-sheet-body">
          {rows.length === 0
            ? <p className="player-empty">No {kind} tracks in this stream</p>
            : (
              <ul className="track-list">
                {rows.map((row) => (
                  <li key={row.id ?? 'off'}>
                    <button
                      type="button"
                      className="track-row"
                      aria-pressed={row.selected}
                      onClick={() => onSelect(row.id)}
                    >
                      <span className="track-copy">
                        <span className="track-label">{row.label}</span>
                        {row.detail && <span className="track-detail">{row.detail}</span>}
                      </span>
                      {row.selected && <Check className="track-check" size={18} aria-hidden="true" />}
                    </button>
                  </li>
                ))}
              </ul>
            )}
        </div>
      </div>
    </dialog>
  )
}

function toRow(track: VideoTrack): Row {
  let language = track.language?.trim()
  if (language) {
    try { language = new Intl.DisplayNames(['en'], { type: 'language' }).of(language) ?? language }
    catch { /* The provider can supply a language name. */ }
  }
  return {
    id: track.id,
    label: track.label,
    detail: language && language.toLowerCase() !== track.label.toLowerCase() ? language : undefined,
    selected: track.selected,
  }
}
