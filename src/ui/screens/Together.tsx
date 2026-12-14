import { Check, Copy, Dices, LogIn, Plus, QrCode, UserRound, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { describeJoinTarget, parseJoinLink, shareJoinLink } from '../../core/room/joinLinks'
import { lanRoomPort } from '../../core/room/roomModels'
import type { GuestRequest, MovieRequest, RoomSession } from '../../core/room/roomModels'
import type { JoinTarget } from '../../core/room/roomModels'
import type { WatchRoom } from '../../core/room/watchRoom'
import { mediaUrl, roomStreamError } from '../../core/playback/source'
import { native } from '../../native'
import { Feedback } from '../components/Feedback'
import { QrImage } from '../components/QrImage'
import { randomRoomName, roomOutcomeDetail, rosterStatus } from './togetherHelpers'
import './together.css'
import { openSheet } from '../components/sheet'

interface TogetherProps {
  room: WatchRoom
  session: RoomSession
  supportsLan: boolean
  canHost?: boolean
  torrentBlocked?: boolean
  screening?: string
  invite?: { link: string; nonce: number }
  onInviteUsed?: () => void
  onScreening: (screening?: { title: string; url: string }) => void
  onWatchScreening: () => void
  onRequestTitle: (movie: MovieRequest) => void
  onBrowseTitles?: () => void
}

export function Together({
  room, session, supportsLan, canHost = true, torrentBlocked = false, screening, invite, onInviteUsed,
  onScreening, onWatchScreening, onRequestTitle, onBrowseTitles,
}: TogetherProps) {
  const active = session.phase === 'live' || session.phase === 'reconnecting'
  const inRoom = active || session.phase === 'connecting'
  const host = session.role === 'host'
  const [showQr, setShowQr] = useState(false)

  function leave() {
    setShowQr(false)
    room.leave()
    onScreening()
  }

  const target: JoinTarget | undefined = host && session.code && (!session.local || session.hostAddress)
    ? { code: session.code, host: session.hostAddress, port: session.port }
    : undefined
  const share = target ? shareJoinLink(target) : undefined

  return (
    <section className={`screen rail-page together${canHost ? '' : ' together--guest-only'}`} aria-labelledby="together-title">
      <div className="section-heading together-heading">
        <h1 id="together-title">Together</h1>
        {inRoom && <button className="control control--danger" type="button" onClick={leave}>Leave room</button>}
      </div>
      {!inRoom && (
        <Lobby key={invite?.nonce ?? 0} room={room} supportsLan={supportsLan} canHost={canHost} session={session}
          inviteLink={invite?.link} onInviteUsed={onInviteUsed} />
      )}
      {session.phase === 'connecting' && <Connecting session={session} onCancel={leave} />}
      {active && host && canHost && (
        <HostRoom room={room} session={session} screening={screening} share={share}
          onScreening={onScreening} onWatchScreening={onWatchScreening}
          onRequestTitle={onRequestTitle} onShowQr={() => setShowQr(true)} />
      )}
      {active && !host && (
        <GuestRoom room={room} session={session} screening={screening} torrentBlocked={torrentBlocked}
          onWatchScreening={onWatchScreening} onBrowseTitles={onBrowseTitles} />
      )}
      {showQr && share && target && (
        <RoomQr link={share} caption={describeJoinTarget(target)} onClose={() => setShowQr(false)} />
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------- lobby

function Lobby({ room, supportsLan, canHost, session, inviteLink, onInviteUsed }: {
  room: WatchRoom
  supportsLan: boolean
  canHost: boolean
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
    <div className="together-lobby">
      {session.phase === 'error' && (
        <Feedback kind="error" title={session.role === 'host' ? 'Room could not start' : 'Could not join the room'}
          message={roomOutcomeDetail(session) || session.message} />
      )}
      {session.phase === 'ended' && (
        <Feedback title="Room ended" message={roomOutcomeDetail(session) || session.message} />
      )}
      <div className={`together-columns${canHost ? '' : ' together-columns--guest-only'}`}>
        {canHost && (
          <div className="together-column">
            <div className="together-group">
              <div className="together-card-heading">
                <span className="together-tile" aria-hidden="true"><Plus size={24} strokeWidth={2} /></span>
                <div className="together-card-copy">
                  <h2>Host a room</h2>
                  <p>{local ? 'Invite people on this Wi-Fi' : 'Invite people from anywhere'}</p>
                </div>
              </div>
              <form className="together-form" onSubmit={hostRoom}>
                {supportsLan
                  ? <label htmlFor="room-connection">Connection</label>
                  : <span className="together-form-label">Internet relay</span>}
                <div className="together-form-action">
                  {supportsLan && (
                    <select id="room-connection" className="control" value={local ? 'lan' : 'relay'}
                      onChange={(event) => setLocal(event.target.value === 'lan')}>
                      <option value="relay">Internet relay</option>
                      <option value="lan">Local network</option>
                    </select>
                  )}
                  <button className="control control--primary" type="submit">Start room</button>
                </div>
              </form>
            </div>
          </div>
        )}
        <div className="together-column">
          <div className="together-group">
            <div className="together-card-heading">
              <span className="together-tile" aria-hidden="true"><LogIn size={24} strokeWidth={2} /></span>
              <div className="together-card-copy">
                <h2>Join a room</h2>
                <p>Use a six-character code or invite link</p>
              </div>
            </div>
            <form className="together-form" onSubmit={joinRoom}>
              <label htmlFor="room-code-input">Room code or link</label>
              <div className="together-form-action">
                <input id="room-code-input" className="room-field" autoComplete="off" autoCapitalize="characters"
                  placeholder="Code or invite link" value={joinInput} aria-invalid={invalid}
                  aria-describedby={invalid ? 'room-code-error' : undefined}
                  onChange={(event) => { setJoinInput(event.target.value); setInvalid(false) }} />
                <button className={canHost ? 'control' : 'control control--primary'} type="submit">Join room</button>
              </div>
              {invalid && (
                <p id="room-code-error" className="together-form-error" role="alert">
                  Enter a six-character room code or a Tandem link.
                </p>
              )}
            </form>
          </div>
        </div>
        <div className="together-block together-profile">
          <h2 className="together-group-label">Your profile</h2>
          <div className="together-group">
            <div className="together-profile-row">
              <div className="together-profile-copy">
                <label className="together-profile-title" htmlFor="room-name">Your name</label>
                <span className="together-profile-note">People in a room see this name.</span>
              </div>
              <div className="together-profile-field">
                <input id="room-name" className="room-field" autoComplete="nickname" maxLength={24}
                  placeholder="Your name" value={name}
                  onChange={(event) => setName(event.target.value)} />
                <button className="icon-button" type="button" aria-label="Random name"
                  onClick={() => setName(randomRoomName(name))}>
                  <Dices size={18} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
        {!canHost && (
          <p className="together-host-note">
            Hosting a room needs Tandem for Windows or Android.
          </p>
        )}
      </div>
    </div>
  )
}

// ----------------------------------------------------------------------- connecting

function Connecting({ session, onCancel }: { session: RoomSession; onCancel: () => void }) {
  return (
    <div className="together-connecting" role="status" aria-live="polite">
      <span className="together-spinner" aria-hidden="true" />
      <div className="together-connecting-copy">
        <p>{session.code ? `Connecting to ${session.code}…` : 'Opening room…'}</p>
        {session.message && <p className="together-room-meta">{session.message}</p>}
      </div>
      <button className="control" type="button" onClick={onCancel}>Cancel</button>
    </div>
  )
}

// ------------------------------------------------------------------------ host room

function HostRoom({ room, session, screening, share, onScreening, onWatchScreening, onRequestTitle, onShowQr }: {
  room: WatchRoom
  session: RoomSession
  screening?: string
  share?: string
  onScreening: TogetherProps['onScreening']
  onWatchScreening: () => void
  onRequestTitle: (movie: MovieRequest) => void
  onShowQr: () => void
}) {
  const reconnecting = session.phase === 'reconnecting'

  function answer(request: GuestRequest, accept: boolean) {
    if (!accept) {
      room.resolve(request.id, false, 'The host declined the request.')
      return
    }
    if (request.kind === 'movie' && request.payload) onRequestTitle(request.payload)
    if (request.kind === 'play' && screening) onWatchScreening()
    room.resolve(request.id, true, 'The host accepted your request.')
  }

  return (
    <div className="together-columns">
      <div className="together-column">
        <div className="together-group">
          <div className="together-invite-head">
            <div className="together-invite-code">
              <p className="together-label">{session.local ? 'Wi-Fi room code' : 'Room code'}</p>
              <strong className="together-room-code" aria-label="Room code">{session.code}</strong>
            </div>
            <span className={`together-pill${reconnecting ? ' together-pill--warn' : ''}`} role="status">
              <span className="together-room-dot" aria-hidden="true" />
              {reconnecting ? 'Reconnecting…' : 'Connected'}
            </span>
          </div>
          <div className="together-room-actions">
            {share && <CopyAction label="Copy link" value={share} />}
            <CopyAction label="Copy code" value={session.code} />
            <button className="control" type="button" onClick={onShowQr}>
              <QrCode size={16} aria-hidden="true" /> Show QR
            </button>
          </div>
          {session.local && session.hostAddress && (
            <div className="together-row">
              <div className="together-address">
                <span className="together-row-label">Wi-Fi address</span>
                <span className="together-address-value">{session.hostAddress}:{session.port}</span>
              </div>
              <CopyAction label="Copy address" value={`${session.hostAddress}:${session.port}`} />
            </div>
          )}
        </div>
        {session.phase === 'live' && (
          <div className="together-block">
            <h2 className="together-group-label">Screening</h2>
            <div className="together-group">
              {screening && (
                <div className="together-screening">
                  <div className="together-screening-copy">
                    <span className="together-label">Now screening</span>
                    <span className="together-screening-title">{screening}</span>
                  </div>
                  <button className="control control--primary" type="button" onClick={onWatchScreening}>
                    Open player
                  </button>
                </div>
              )}
              <StreamForm onScreening={onScreening} screening={screening} local={session.local} />
            </div>
          </div>
        )}
      </div>
      <div className="together-column">
        <People room={room} session={session} host />
        {session.requests.length > 0 && (
          <section className="together-block room-requests">
            <h2>Requests</h2>
            <ul className="together-group together-list">
              {session.requests.map((request) => (
                <li key={request.id} className="together-room-request">
                  <p>
                    {request.name || 'Guest'} asked to {request.kind === 'movie'
                      ? `watch ${request.payload?.title || 'a title'}`
                      : request.kind}
                  </p>
                  <div className="together-room-request-actions">
                    <button className="control" type="button" onClick={() => answer(request, false)}>Decline</button>
                    <button className="control" type="button" onClick={() => answer(request, true)}>Accept</button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  )
}

function StreamForm({ onScreening, screening, local }: {
  onScreening: TogetherProps['onScreening']
  screening?: string
  local: boolean
}) {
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
    <form className="together-stream" onSubmit={open}>
      <label htmlFor="room-stream-url">{screening ? 'Open another stream' : 'Direct stream URL'}</label>
      <div className="together-stream-row">
        <input id="room-stream-url" className="room-field" inputMode="url" aria-invalid={Boolean(error)}
          aria-describedby={error ? 'room-stream-error' : undefined} value={value}
          onChange={(event) => { setValue(event.target.value); setError(undefined) }} />
        <button className="control control--primary" type="submit">Open stream</button>
      </div>
      {error && <p id="room-stream-error" className="together-form-error" role="alert">{error}</p>}
    </form>
  )
}

// ------------------------------------------------------------------------ guest room

function GuestRoom({ room, session, screening, torrentBlocked, onWatchScreening, onBrowseTitles }: {
  room: WatchRoom
  session: RoomSession
  screening?: string
  torrentBlocked: boolean
  onWatchScreening: () => void
  onBrowseTitles?: () => void
}) {
  const reconnecting = session.phase === 'reconnecting'
  const pending = session.pendingRequest
  const playing = session.lastState?.playing === true

  function ask(kind: 'play' | 'pause') {
    room.request(kind)
  }

  return (
    <div className="together-guest">
      <div className="together-group together-room-status">
        <div className="together-room-status-head">
          <h2>Screening room</h2>
          <span className={`together-pill${reconnecting ? ' together-pill--warn' : ''}`} role="status">
            <span className="together-room-dot" aria-hidden="true" />
            {reconnecting ? 'Reconnecting…' : 'Connected'}
          </span>
        </div>
        <p className="together-room-meta">{session.local ? 'Wi-Fi room' : 'Online room'}</p>
        {torrentBlocked && (
          <p className="together-torrent-warning" role="alert">
            The host is playing a torrent. Browsers can&apos;t join this source.
          </p>
        )}
        {screening && !torrentBlocked && (
          <div className="together-screening">
            <div className="together-screening-copy">
              <span className="together-label">Now screening</span>
              <span className="together-screening-title">{screening}</span>
            </div>
            <button className="control control--primary" type="button" onClick={onWatchScreening}>
              Open player
            </button>
          </div>
        )}
      </div>
      <People room={room} session={session} />
      <section className="together-block room-requests">
        <h2>Requests</h2>
        <div className="together-group">
          {pending ? (
            <div className="together-action-row together-action-row--status">
              <span className="together-spinner" aria-hidden="true" />
              <span>{pendingLabel(pending)}</span>
            </div>
          ) : (
            <>
              {screening && (
                <button className="together-action-row" type="button" onClick={() => ask(playing ? 'pause' : 'play')}>
                  {playing ? 'Ask to pause' : 'Ask to play'}
                </button>
              )}
              <button className="together-action-row" type="button" onClick={() => onBrowseTitles?.()}>
                Request a title
              </button>
              {!screening && !torrentBlocked && (
                <p className="together-room-note">The host has nothing playing yet. Pick a title and they can load it.</p>
              )}
            </>
          )}
        </div>
      </section>
      {session.lastResult?.message && (
        <p className="together-room-note together-room-note--free" role="status">{session.lastResult.message}</p>
      )}
    </div>
  )
}

function pendingLabel(kind: GuestRequest['kind']): string {
  if (kind === 'pause') return 'Waiting to pause'
  if (kind === 'play') return 'Waiting to play'
  return 'Waiting for the host to look at your title'
}

// ------------------------------------------------------------------------ components

function People({ room, session, host = false }: { room: WatchRoom; session: RoomSession; host?: boolean }) {
  const count = session.participants.length
  return (
    <section className="together-block room-members">
      <h2>People ({count})</h2>
      {count > 0 ? (
        <ul className="together-group together-list">
          {session.participants.map((participant) => (
            <li key={participant.id}>
              <span className="together-room-avatar" aria-hidden="true">
                {participantInitials(participant.name) || <UserRound size={17} />}
              </span>
              <span className="together-member">
                <span className="together-member-name">{participant.name || 'Guest'}</span>
                <span className="together-member-status">{rosterStatus(participant, host)}</span>
              </span>
              {host && !participant.self && participant.id !== 'host' && (
                <button className="together-text-action together-text-action--danger" type="button"
                  aria-label={`Remove ${participant.name}`} onClick={() => room.kick(participant.id)}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="together-room-note together-room-note--free">Waiting for the room…</p>}
    </section>
  )
}

function participantInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  const first = words[0]?.charAt(0).toUpperCase() ?? ''
  const second = words.length > 1 ? words[1].charAt(0).toUpperCase() : ''
  return first + second
}

function CopyAction({ label, value }: { label: string; value: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'error'>('idle')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  function copy() {
    if (!navigator.clipboard) {
      setState('error')
      return
    }
    void navigator.clipboard.writeText(value).then(() => {
      window.clearTimeout(timer.current)
      setState('copied')
      timer.current = window.setTimeout(() => setState('idle'), 1_600)
    }, () => setState('error'))
  }

  const Icon = state === 'copied' ? Check : Copy
  return (
    <div className="together-copy">
      <button type="button" className="control" onClick={copy} aria-live="polite">
        <Icon size={16} aria-hidden="true" /> {state === 'copied' ? 'Copied' : label}
      </button>
      {state === 'error' && (
        <input className="room-field together-copy-fallback" aria-label={`${label} text`} readOnly value={value}
          onFocus={(event) => event.currentTarget.select()} />
      )}
    </div>
  )
}

function RoomQr({ link, caption, onClose }: { link: string; caption: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = dialog.current
    openSheet(element)
    return () => element?.close()
  }, [])

  return (
    <dialog className="sheet room-qr" ref={dialog} aria-labelledby="room-qr-title"
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="sheet-content">
        <div className="sheet-header">
          <h2 id="room-qr-title">Scan to join</h2>
          <button type="button" className="icon-button" aria-label="Close QR" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <QrImage value={link} label="Room invite QR code" size={220} />
        <p className="room-qr-caption">{caption}</p>
      </div>
    </dialog>
  )
}
