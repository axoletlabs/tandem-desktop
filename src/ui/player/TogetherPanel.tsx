import { Check, RefreshCw, X } from 'lucide-react'
import { useEffect, useId, useRef } from 'react'
import type { GuestRequest, RoomPhase, RoomSession } from '../../core/room/roomModels'
import './player.css'
import { openSheet } from '../components/sheet'

export interface TogetherPanelProps {
  session: RoomSession
  onClose: () => void
  onResync: () => void
  onOpenRoom: () => void
  onAnswerRequest?: (request: GuestRequest, accepted: boolean) => void
  synced?: boolean
}

const phaseLabels: Record<RoomPhase, string> = {
  idle: 'Not in a room',
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
  ended: 'Room ended',
  error: 'Connection error',
}

export function TogetherPanel({ session, onClose, onResync, onOpenRoom, onAnswerRequest, synced }: TogetherPanelProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const live = session.phase === 'live'
  // A terminal session can retain the last roster when the player opens again for solo playback.
  const active = live || session.phase === 'connecting' || session.phase === 'reconnecting'
  const guest = active && session.role === 'guest'
  const host = active && session.role === 'host'
  const roleLabel = host ? 'Host' : guest ? 'Guest' : undefined
  const people = active ? session.participants.length : 0
  const meta = [roleLabel, people > 0 ? `${people} in the room` : undefined].filter(Boolean).join(' · ')
  const drift = synced === false && live

  useEffect(() => {
    const element = dialog.current
    openSheet(element)
    return () => element?.close()
  }, [])

  return (
    <dialog
      className="sheet player-sheet player-sheet--together"
      ref={dialog}
      aria-labelledby={heading}
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div className="player-sheet-inner">
        <div className="player-sheet-head">
          <h2 id={heading}>Watch together</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="player-sheet-body together-body">
          <div className="together-summary">
            <div className="together-status">
              <span className={`together-dot together-dot--${session.phase}`} aria-hidden="true" />
              <span>{phaseLabels[session.phase]}</span>
            </div>
            {meta && <p className="together-meta">{meta}</p>}
            {host && session.code && (
              <div className="together-code">
                <span className="together-code-label">Room code</span>
                <strong>{session.code}</strong>
              </div>
            )}
          </div>

          {live && guest && synced !== undefined && (
            <p className="together-note" role="status">{drift ? 'Out of sync with the host' : 'In sync with the host'}</p>
          )}

          {session.message && session.phase !== 'error' && <p className="together-message">{session.message}</p>}
          {(session.reason ?? (session.phase === 'error' ? session.message : undefined)) && (
            <p className="together-message together-message--error">
              {session.reason ?? session.message}
            </p>
          )}

          {people > 0 && (
            <ul className="together-people" aria-label="In the room">
              {session.participants.map((participant) => (
                <li key={participant.id}>
                  <span className="together-avatar" aria-hidden="true">
                    {participant.name.trim().charAt(0).toUpperCase() || '?'}
                  </span>
                  <span className="together-name">{participant.name}</span>
                  {participant.self && <span className="together-self">You</span>}
                  {!participant.connected && <span className="together-away">Away</span>}
                </li>
              ))}
            </ul>
          )}

          {host && onAnswerRequest && session.requests.length > 0 && (
            <ul className="together-requests" aria-label="Guest requests">
              {session.requests.map((request) => (
                <li key={request.id}>
                  <div className="together-request-copy">
                    <span className="together-name">{request.name}</span>
                    <span className="together-request-kind">{requestLabel(request)}</span>
                  </div>
                  <div className="together-request-actions">
                    <button type="button" className="request-accept" onClick={() => onAnswerRequest(request, true)}>
                      <Check size={15} aria-hidden="true" />Accept
                    </button>
                    <button type="button" className="request-decline" onClick={() => onAnswerRequest(request, false)}>
                      Decline
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {guest && session.pendingRequest && (
            <p className="together-note" role="status">
              {pendingLabel(session.pendingRequest)}
            </p>
          )}

          {host && onAnswerRequest && session.requests.length === 0 && live && (
            <p className="together-note">No requests waiting</p>
          )}
        </div>

        <div className="together-actions">
          {live && (
            <button type="button" className="control control--primary" onClick={onResync}>
              <RefreshCw size={16} aria-hidden="true" />
              {guest ? 'Catch up' : 'Resync'}
            </button>
          )}
          <button type="button" className={live ? 'control' : 'control control--primary'} onClick={onOpenRoom}>
            Open room
          </button>
        </div>
      </div>
    </dialog>
  )
}

function requestLabel(request: GuestRequest): string {
  switch (request.kind) {
    case 'play':
      return 'asked to play'
    case 'pause':
      return 'asked to pause'
    case 'movie':
      return request.payload?.title ? `asked for ${request.payload.title}` : 'asked for a film'
  }
}

function pendingLabel(kind: GuestRequest['kind']): string {
  switch (kind) {
    case 'play':
      return 'Waiting for the host to play'
    case 'pause':
      return 'Waiting for the host to pause'
    case 'movie':
      return 'Waiting for the host to change the film'
  }
}
