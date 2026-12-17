import { Check, Copy, MonitorSmartphone, RefreshCw, Smartphone } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { FormEvent } from 'react'
import { computerOfflineMessage, engineOfflineMessage, pairingCodeDigits } from '../../native/computer'
import type { ComputerLink, ComputerServer, ComputerServerInfo, ComputerState } from '../../native/computer'
import { native } from '../../native'
import { QrImage } from '../components/QrImage'
import './computer.css'

const enabledPreference = 'computer-enabled'

function message(error: unknown): string {
  if (typeof error === 'string') return error
  return error instanceof Error ? error.message : 'The computer did not answer.'
}

function spacedCode(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`
}

/** The desktop app's half: the server phones pair with. */
export function ComputerServerPane({ server }: { server: ComputerServer }) {
  const [info, setInfo] = useState<ComputerServerInfo>()
  const [enabled, setEnabled] = useState(() => native.preferences.get(enabledPreference) === 'on')
  const [changing, setChanging] = useState(false)
  const [error, setError] = useState<string>()
  const [copied, setCopied] = useState(false)
  const [confirmForget, setConfirmForget] = useState(false)
  const [expiresIn, setExpiresIn] = useState(0)
  const alive = useRef(true)

  function accept(next: ComputerServerInfo) {
    if (!alive.current) return
    setInfo(next)
    setExpiresIn(next.codeExpiresInSeconds ?? 0)
  }

  useEffect(() => {
    alive.current = true
    let starting = false
    const refresh = async () => {
      try {
        const next = await server.info()
        accept(next)
        // Switched on earlier but not running, as after a launch whose start failed: try once
        // more, and say why if it fails again.
        if (!next.running && !starting && native.preferences.get(enabledPreference) === 'on') {
          starting = true
          try {
            accept(await server.start())
          } catch (reason) {
            if (alive.current) setError(message(reason))
          } finally {
            starting = false
          }
        }
      } catch (reason) {
        if (alive.current) setError(message(reason))
      }
    }
    void refresh()
    const unsubscribe = server.subscribe(() => { void refresh() })
    return () => {
      alive.current = false
      unsubscribe()
    }
  }, [server])

  useEffect(() => {
    if (expiresIn <= 0) return
    const timer = window.setTimeout(() => setExpiresIn((value) => value - 1), 1000)
    return () => window.clearTimeout(timer)
  }, [expiresIn])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])

  async function toggle(next: boolean) {
    setChanging(true)
    setError(undefined)
    try {
      if (next) accept(await server.start())
      else await server.stop()
      native.preferences.set(enabledPreference, next ? 'on' : 'off')
      setEnabled(next)
      if (!next) setInfo(await server.info())
    } catch (reason) {
      setError(message(reason))
    } finally {
      if (alive.current) setChanging(false)
    }
  }

  const running = Boolean(enabled && info?.running)
  const phones = info?.phones ?? []

  return (
    <div className="computer-pane">
      <div className="inset">
        <label className="settings-row">
          <span className="settings-row-copy">
            <span>Let phones use this computer</span>
            <span id="computer-description" className="settings-row-note">Starts this computer's torrents and streams them to a paired phone.</span>
          </span>
          <input className="tandem-switch" type="checkbox" role="switch" aria-describedby="computer-description"
            checked={enabled} disabled={changing} onChange={(event) => { void toggle(event.target.checked) }} />
        </label>
      </div>

      {error && <p className="settings-note settings-note--error" role="alert">{error}</p>}

      {enabled && !running && !error && <p className="settings-note">Starting the server…</p>}

      {running && !info?.url && (
        <p className="settings-note">This computer has no Wi-Fi or Ethernet address yet. Connect it to the same network as your phone, then switch this off and on.</p>
      )}

      {running && (
        <>
          <div className="inset">
            {info?.url && (
              <div className="settings-row">
                <span className="settings-row-copy">
                  <span>On this Wi-Fi</span>
                  <span className="settings-row-note">On your phone, open this address on the same Wi-Fi, or scan the code below.</span>
                </span>
                <span className="settings-value">{info.url}</span>
              </div>
            )}
            <div className="settings-row">
              <span className="settings-row-copy">
                <span>Away from home</span>
                <span className="settings-row-note">Through the Tandem relay</span>
              </span>
              <span id="computer-relay" className={`settings-value${info?.relayConnected ? '' : ' settings-sign-in'}`} role="status">
                {info?.relayConnected ? 'Connected' : 'Not connected'}
              </span>
            </div>
          </div>
          <p className="settings-note">Video played away from home travels through the Tandem relay.</p>
        </>
      )}

      {info?.url && (
        <div className="computer-address-block">
          <div className="computer-address">
            <span className="computer-address-value">{info.url}</span>
            <button type="button" className="control computer-copy" onClick={() => {
              void navigator.clipboard?.writeText(info.url ?? '').then(() => setCopied(true), () => undefined)
            }}>
              {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <div className="computer-qr">
            <QrImage value={info.url} label="Address for opening Tandem on your phone" size={168} />
          </div>
        </div>
      )}

      {running && (
        <>
          <div className="inset">
            <div className="settings-row">
              <span className="settings-row-copy">
                <span>Pairing code</span>
                <span className="settings-row-note">
                  {info?.code
                    ? expiresIn > 0
                      ? `Works once, for ${Math.max(1, Math.ceil(expiresIn / 60))} more min.`
                      : 'Ask for a new code when it runs out.'
                    : 'No code yet.'}
                </span>
              </span>
              {/* The visible label above names it; an aria-label here would hide the digits. */}
              <span className="settings-value computer-code">
                {info?.code && expiresIn > 0 ? spacedCode(info.code) : '—'}
              </span>
            </div>
            <button type="button" className="settings-row" disabled={changing} onClick={() => {
              void server.newCode().then(accept, (reason: unknown) => setError(message(reason)))
            }}>
              <span><RefreshCw size={18} aria-hidden="true" />New code</span>
              <span className="settings-value">Makes the old one useless</span>
            </button>
          </div>

          <div className="inset">
            <div className="settings-row">
              <span><Smartphone size={18} aria-hidden="true" />Paired phones</span>
              <span className="settings-value">{phones.length === 0 ? 'None yet' : phones.length}</span>
            </div>
            {phones.map((phone) => (
              <div className="settings-row" key={`${phone.name}|${phone.pairedAt}`}>
                <span>{phone.name}</span>
                <span className="settings-value">{new Date(phone.pairedAt).toLocaleDateString('en', { month: 'short', day: 'numeric' })}</span>
              </div>
            ))}
            {phones.length > 0 && (
              <button type="button" className={`settings-row${confirmForget ? ' computer-danger' : ''}`} onClick={() => {
                if (!confirmForget) {
                  setConfirmForget(true)
                  return
                }
                setConfirmForget(false)
                void server.forgetPhones().then(accept, (reason: unknown) => setError(message(reason)))
              }}>
                <span>{confirmForget ? 'Forget every paired phone?' : 'Forget all phones'}</span>
                {confirmForget && <span className="settings-value settings-sign-in">Tap again to confirm</span>}
              </button>
            )}
          </div>
          <p className="settings-note">If Windows asks, let Tandem through the firewall on private networks.</p>
        </>
      )}
    </div>
  )
}

/** The phone's half: on the page the computer served, and on the HTTPS site through the relay. */
export function ComputerPairPane({ link }: { link: ComputerLink }) {
  const remote = link.via === 'relay'
  const subscribe = useCallback((listener: () => void) => link.subscribe(listener), [link])
  const getState = useCallback(() => link.getState(), [link])
  const state = useSyncExternalStore(subscribe, getState, getState)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    void link.check()
    const visible = () => { if (!document.hidden) void link.check() }
    document.addEventListener('visibilitychange', visible)
    return () => {
      alive.current = false
      document.removeEventListener('visibilitychange', visible)
    }
  }, [link])

  async function pair(event: FormEvent) {
    event.preventDefault()
    if (busy || code.length !== 6) return
    setBusy(true)
    setError(undefined)
    try {
      await link.pair(code)
      setCode('')
    } catch (reason) {
      if (alive.current) setError(message(reason))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  return (
    <div className="computer-pane">
      <ComputerStatus state={state} remote={remote} onRetry={() => { void link.check() }} />
      {(state.phase === 'unpaired' || state.phase === 'offline') && (
        <form className="inset computer-form" onSubmit={(event) => { void pair(event) }}>
          <div className="settings-row">
            <span className="settings-row-copy">
              <label htmlFor="computer-pairing-code">Pairing code</label>
              <span className="settings-row-note">Settings, then Use my computer, on the PC.</span>
            </span>
          </div>
          <div className="computer-form-row">
            <input id="computer-pairing-code" className="room-field computer-code-input" inputMode="numeric"
              autoComplete="one-time-code" maxLength={7} placeholder="6 digits"
              value={code ? spacedCode(code) : ''} aria-invalid={Boolean(error)}
              aria-describedby={error ? 'computer-pairing-error' : undefined} disabled={busy}
              onChange={(event) => setCode(pairingCodeDigits(event.target.value))} />
            <button className="control control--primary" type="submit" disabled={busy || code.length !== 6}>
              {busy ? 'Pairing…' : 'Pair'}
            </button>
          </div>
        </form>
      )}
      {error && <p id="computer-pairing-error" className="settings-note settings-note--error" role="alert">{error}</p>}
      {state.phase === 'paired' && (
        <div className="inset">
          <button type="button" className="settings-row" onClick={() => { void link.forget() }}>
            <span><MonitorSmartphone size={18} aria-hidden="true" />{remote ? 'Forget this computer' : 'Forget this phone'}</span>
            <span className="settings-value">Stops pairing</span>
          </button>
        </div>
      )}
    </div>
  )
}

function ComputerStatus({ state, remote, onRetry }: { state: ComputerState; remote: boolean; onRetry: () => void }) {
  const status = state.phase === 'checking' ? 'Checking…'
    : state.phase === 'paired' ? (remote && state.name ? `Paired with ${state.name}` : 'Paired')
      : state.phase === 'offline' ? 'Not responding'
        : state.phase === 'disconnected' ? 'Computer offline'
          : 'Not paired'
  const note = state.phase === 'checking' ? (remote ? 'Asking the Tandem relay.' : 'Asking the computer.')
    : state.phase === 'paired'
      ? (remote
        ? `Torrents play through ${state.name ?? 'your computer'} by way of the Tandem relay.`
        : `Torrents play through ${state.name ?? 'this computer'}${state.version ? ` (Tandem ${state.version})` : ''}.`)
      : state.phase === 'offline'
        ? (remote ? 'The Tandem relay is not answering. Check this phone\'s connection.' : `${computerOfflineMessage} Both must be on the same Wi-Fi.`)
        : state.phase === 'disconnected'
          ? `${engineOfflineMessage} Check that Tandem is open on it, with Use my computer switched on.`
          : 'Open Tandem on the computer and type its pairing code.'
  return (
    <div className="inset">
      <div className="settings-row">
        <span className="settings-row-copy">
          <span>{state.name ?? 'This computer'}</span>
          <span className="settings-row-note">{note}</span>
        </span>
        <span className={`settings-value${state.phase === 'paired' ? '' : ' settings-sign-in'}`} role="status">
          {state.phase === 'paired' && <Check size={16} aria-hidden="true" />}
          {status}
        </span>
      </div>
      {(state.phase === 'offline' || state.phase === 'disconnected') && (
        <button type="button" className="settings-row" onClick={onRetry}>
          <span><RefreshCw size={18} aria-hidden="true" />Try again</span>
        </button>
      )}
    </div>
  )
}
