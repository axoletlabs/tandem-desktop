import { Check, Copy, QrCode, UserRound, UserRoundX, X } from 'lucide-react'
import { QrImage } from '../components/QrImage'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { describeJoinTarget, parseJoinLink, shareJoinLink } from '../../core/room/joinLinks'
import { lanRoomPort } from '../../core/room/roomModels'
import type { GuestRequest, MovieRequest, RoomSession } from '../../core/room/roomModels'
import type { WatchRoom } from '../../core/room/watchRoom'
import { Feedback } from '../components/Feedback'
import { mediaUrl, roomStreamError } from '../../core/playback/source'
import { native } from '../../native'
import './together.css'

interface TogetherProps {
  room: WatchRoom
  session: RoomSession
  supportsLan: boolean
  screening?: string
  invite?: { link: string; nonce: number }
  onInviteUsed?: () => void
  onScreening: (screening?: { title: string; url: string }) => void
  onWatchScreening: () => void
  onRequestTitle: (movie: MovieRequest) => void
}

export function Together({ room, session, supportsLan, screening, invite, onInviteUsed, onScreening, onWatchScreening, onRequestTitle }: TogetherProps) {
  const active = session.phase === 'live' || session.phase === 'reconnecting'
  const inRoom = active || session.phase === 'connecting'
  const host = session.role === 'host'
  const [showQr, setShowQr] = useState(false)

  function leave() {
    setShowQr(false)
    room.leave()
    onScreening()
  }

  function answer(request: GuestRequest, accept: boolean) {
    if (!accept) {
      room.resolve(request.id, false, 'The host declined the request.')
      return
    }
    if (request.kind === 'movie' && request.payload) onRequestTitle(request.payload)
    if (request.kind === 'play' && screening) onWatchScreening()
    room.resolve(request.id, true, 'The host accepted your request.')
  }

  const target = host && session.code && (!session.local || session.hostAddress) ? {
    code: session.code, host: session.hostAddress, port: session.port,
  } : undefined
  const share = target ? shareJoinLink(target) : undefined

  return (
    <section className="screen rail-page together" aria-labelledby="together-title">
      <div className="section-heading together-heading">
        <h1 id="together-title">Together</h1>
        {inRoom && <button className="control" type="button" onClick={leave}>Leave room</button>}
      </div>
      {!inRoom && <Lobby key={invite?.nonce ?? 0} room={room} supportsLan={supportsLan} session={session}
        inviteLink={invite?.link} onInviteUsed={onInviteUsed} />}
      {inRoom && (
        <>
          <div className="room-overview">
            <div className="room-summary">
              <div className="section-heading">
                <h2>{host ? 'Your room' : 'Screening room'}</h2>
                <span className="room-status" role="status">
                  {session.phase === 'connecting' ? 'Connecting…' : session.phase === 'reconnecting' ? 'Reconnecting…' : 'Connected'}
                </span>
              </div>
              {host && session.code && (
                <div className="room-invite">
                  <div className="room-code"><span>Room code</span><strong aria-label="Room code">{session.code}</strong></div>
                  {share && (
                    <div className="room-share-actions">
                      <CopyLink link={share} />
                      <button type="button" className="control" onClick={() => setShowQr(true)}>
                        <QrCode size={17} aria-hidden="true" /> Show QR
                      </button>
                    </div>
                  )}
                </div>
              )}
              {session.message && <p className="room-message">{session.message}</p>}
              {host && session.phase === 'live' && <StreamForm onScreening={onScreening} screening={screening} local={session.local} />}
            </div>
            <div className="room-members">
              <h2>Members</h2>
              {session.participants.length > 0 ? (
                <ul className="inset">
                  {session.participants.map((member) => (
                    <li key={member.id}>
                      <UserRound size={17} aria-hidden="true" />
                      <span className="room-member-name">{member.name}</span>
                      <span className="room-member-status">
                        {member.id === 'host' ? 'Host' : member.self ? 'You' : member.connected ? 'Guest' : 'Reconnecting'}
                      </span>
                      {host && member.id !== 'host' && (
                        <button className="icon-button" type="button" aria-label={`Remove ${member.name}`}
                          onClick={() => room.kick(member.id)}><UserRoundX size={16} aria-hidden="true" /></button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : <p className="room-message">Waiting for the room…</p>}
            </div>
          </div>
          {host && session.requests.length > 0 && (
            <section className="room-requests" aria-label="Guest requests">
              <h2>Requests</h2>
              <ul className="inset">
                {session.requests.map((request) => (
                  <li key={request.id}>
                    <span>{request.name || 'Guest'} asked to {request.kind === 'movie' ? `watch ${request.payload?.title || 'a title'}` : request.kind}</span>
                    <div className="room-share-actions">
                      <button type="button" className="control" onClick={() => answer(request, false)}>Decline</button>
                      <button type="button" className="control" onClick={() => answer(request, true)}>Accept</button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {!host && session.lastResult?.message && <p role="status" className="room-message">{session.lastResult.message}</p>}
          {active && screening && (
            <section className="room-screening" aria-label="Current screening">
              <div className="section-heading">
                <h2>{screening}</h2>
                <button className="control" type="button" onClick={onWatchScreening}>Open player</button>
              </div>
            </section>
          )}
        </>
      )}
      {showQr && share && target && (
        <RoomQr link={share} caption={describeJoinTarget(target)} onClose={() => setShowQr(false)} />
      )}
    </section>
  )
}

function Lobby({ room, supportsLan, session, inviteLink, onInviteUsed }: {
  room: WatchRoom
  supportsLan: boolean
  session: RoomSession
  inviteLink?: string
  onInviteUsed?: () => void
}) {
  const [name, setName] = useState(() => native.preferences.get('room-name') ?? '')
  const [joinInput, setJoinInput] = useState(inviteLink ?? '')
  const [local, setLocal] = useState(false)
  const [invalid, setInvalid] = useState(false)

  function hostRoom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    native.preferences.set('room-name', name.trim())
    if (local) void room.hostLocal(name, lanRoomPort)
    else room.hostRelay(name)
  }

  function joinRoom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const target = parseJoinLink(joinInput)
    if (!target) {
      setInvalid(true)
      return
    }
    native.preferences.set('room-name', name.trim())
    onInviteUsed?.()
    room.join(target, name)
  }

  return (
    <div className="room-lobby">
      {session.phase === 'error' && <Feedback kind="error" title={session.role === 'host' ? 'Room could not start' : 'Could not join the room'}
        message={session.message} />}
      {session.phase === 'ended' && <Feedback title="Room ended" message={session.message} />}
      <div className="room-entry">
        <div className="room-entry-row">
          <label htmlFor="room-name">Your name</label>
          <div className="room-entry-action">
            <input id="room-name" autoComplete="nickname" maxLength={24} className="room-field" value={name}
              onChange={(event) => setName(event.target.value)} />
          </div>
        </div>
        <form className="room-entry-row" onSubmit={hostRoom}>
          {supportsLan ? <label htmlFor="room-connection">Connection</label> : <span>Internet relay</span>}
          <div className="room-entry-action">
            {supportsLan && <select id="room-connection" className="control" value={local ? 'lan' : 'relay'}
              onChange={(event) => setLocal(event.target.value === 'lan')}>
              <option value="relay">Internet relay</option>
              <option value="lan">Local network</option>
            </select>}
            <button className="control control--primary" type="submit">Start room</button>
          </div>
        </form>
        <form className="room-entry-row" onSubmit={joinRoom}>
          <label htmlFor="room-code-input">Room code or link</label>
          <div className="room-entry-action">
            <input id="room-code-input" autoComplete="off" className="room-field" value={joinInput}
              aria-invalid={invalid} aria-describedby={invalid ? 'room-code-error' : undefined}
              onChange={(event) => { setJoinInput(event.target.value); setInvalid(false) }} />
            <button className="control" type="submit">Join room</button>
          </div>
          {invalid && <p id="room-code-error" className="room-form-error" role="alert">Enter a six-character room code or a Tandem link.</p>}
        </form>
      </div>
    </div>
  )
}

function StreamForm({ onScreening, screening, local }: { onScreening: TogetherProps['onScreening']; screening?: string; local: boolean }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState<string>()

  function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const url = mediaUrl(value)
    if (!url || (!local && !url.startsWith('https:'))) {
      setError(local ? 'Enter a valid HTTP or HTTPS stream URL.' : 'Enter a valid HTTPS stream URL.')
      return
    }
    const problem = roomStreamError(url, local)
    if (problem) {
      setError(problem)
      return
    }
    const filename = new URL(url).pathname.split('/').filter(Boolean).at(-1)
    let title = filename ?? 'Room screening'
    try { title = decodeURIComponent(title) } catch { /* Display the original filename. */ }
    onScreening({ title, url })
    setValue('')
    setError(undefined)
  }

  return (
    <form className="room-stream-form" onSubmit={open}>
      <label htmlFor="room-stream-url">{screening ? 'Open another stream' : 'Direct stream URL'}</label>
      <div className="room-form-row">
        <input id="room-stream-url" className="room-field" inputMode="url" aria-invalid={Boolean(error)} value={value}
          aria-describedby={error ? 'room-stream-error' : undefined}
          onChange={(event) => { setValue(event.target.value); setError(undefined) }} />
        <button className="control control--primary" type="submit">Open stream</button>
      </div>
      {error && <p id="room-stream-error" className="room-form-error" role="alert">{error}</p>}
    </form>
  )
}

function CopyLink({ link }: { link: string }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  function copy() {
    if (!navigator.clipboard) {
      setCopyState('error')
      return
    }
    void navigator.clipboard.writeText(link).then(() => {
      window.clearTimeout(timer.current)
      setCopyState('copied')
      timer.current = window.setTimeout(() => setCopyState('idle'), 1_600)
    }, () => setCopyState('error'))
  }

  const Icon = copyState === 'copied' ? Check : Copy
  return (
    <div className="room-copy">
      <button type="button" className="control" onClick={copy} aria-live="polite">
        <Icon size={16} aria-hidden="true" /> {copyState === 'copied' ? 'Copied' : 'Copy link'}
      </button>
      {copyState === 'error' && <input className="room-field room-link" aria-label="Room invite link" readOnly value={link}
        onFocus={(event) => event.currentTarget.select()} />}
    </div>
  )
}

function RoomQr({ link, caption, onClose }: { link: string; caption: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  return (
    <dialog className="sheet room-qr" ref={dialog} aria-labelledby="room-qr-title"
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="sheet-content">
        <div className="sheet-header">
          <h2 id="room-qr-title">Join this room</h2>
          <button type="button" className="icon-button" aria-label="Close QR" onClick={onClose}><X size={18} aria-hidden="true" /></button>
        </div>
        <QrImage value={link} label="Room invite QR code" size={220} />
        <p className="room-qr-caption">{caption}</p>
      </div>
    </dialog>
  )
}
