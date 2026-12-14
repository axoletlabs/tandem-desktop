import { ArrowUpRight, X } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { displayName, initials } from '../../core/stremio/account'
import type { StremioAccount, StremioAccountClient } from '../../core/stremio/account'
import { awaitLinkApproval } from '../../core/stremio/stremioLink'
import type { StremioLink } from '../../core/stremio/stremioLink'
import { native } from '../../native'
import { QrImage } from '../components/QrImage'
import './account.css'
import { openSheet } from '../components/sheet'

type LinkState =
  | { phase: 'preparing' }
  | { phase: 'waiting' | 'authorizing'; link: StremioLink }
  | { phase: 'error'; message: string; link?: StremioLink }

interface AccountSheetProps {
  account?: StremioAccount
  client: StremioAccountClient
  onSignIn: (account: StremioAccount) => Promise<void>
  onSignOut: () => Promise<void>
  onClose: () => void
}

function message(error: unknown): string {
  return typeof error === 'string' ? error
    : error instanceof Error ? error.message : 'Stremio sign-in could not finish.'
}

export function AccountSheet({ account, client, onSignIn, onSignOut, onClose }: AccountSheetProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const [state, setState] = useState<LinkState>({ phase: 'preparing' })
  const [attempt, setAttempt] = useState(0)
  const [notice, setNotice] = useState<string>()
  const [confirm, setConfirm] = useState(false)
  const [signingOut, setSigningOut] = useState(false)

  useEffect(() => {
    const element = dialog.current
    openSheet(element)
    return () => element?.close()
  }, [])

  useEffect(() => {
    if (account) return
    const abort = new AbortController()
    async function signIn() {
      let link: StremioLink | undefined
      try {
        await Promise.resolve()
        abort.signal.throwIfAborted()
        link = await client.linkCreate(abort.signal)
        abort.signal.throwIfAborted()
        setState({ phase: 'waiting', link })
        const approval = await awaitLinkApproval(link.code, (code, signal) => client.linkRead(code, signal), { signal: abort.signal })
        abort.signal.throwIfAborted()
        if (approval.status !== 'authKey') {
          setState({ phase: 'error', link, message: 'message' in approval ? approval.message : 'Try a new sign-in link.' })
          return
        }
        setState({ phase: 'authorizing', link })
        const next = await client.loginWithToken(approval.key, abort.signal)
        abort.signal.throwIfAborted()
        await onSignIn(next)
      } catch (reason) {
        if (!abort.signal.aborted) setState({ phase: 'error', message: message(reason), link })
      }
    }
    void signIn()
    return () => abort.abort()
  }, [account, attempt, client, onSignIn])

  const currentLink = 'link' in state ? state.link : undefined

  function retry() {
    setNotice(undefined)
    setState({ phase: 'preparing' })
    setAttempt((previous) => previous + 1)
  }

  async function signOut() {
    setSigningOut(true)
    setNotice(undefined)
    try {
      await onSignOut()
      setConfirm(false)
      setState({ phase: 'preparing' })
    } catch (error) {
      setNotice(message(error))
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <dialog className="sheet account-sheet" aria-labelledby={title} ref={dialog}
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="sheet-content">
        <div className="sheet-header">
          <h2 id={title}>{account ? 'Stremio account' : 'Sign in to Stremio'}</h2>
          <button type="button" className="icon-button" aria-label="Close account" onClick={onClose}><X size={18} aria-hidden="true" /></button>
        </div>
        {account ? (
          <>
            <AccountIdentity account={account} />
            {confirm && <p className="account-help">Sign out of Stremio on this device?</p>}
            <div className="account-actions">
              {confirm && <button className="control" disabled={signingOut} onClick={() => setConfirm(false)}>Keep account</button>}
              <button className="control account-danger" type="button" disabled={signingOut}
                onClick={() => { if (confirm) void signOut(); else setConfirm(true) }}>
                {signingOut ? 'Signing out…' : 'Sign out'}
              </button>
            </div>
          </>
        ) : (
          <>
            {currentLink && state.phase !== 'error' && (
              <div className="account-qr">
                <QrImage label="Stremio sign-in QR code" size={200} value={currentLink.link} />
                <p className="account-help">Scan the code or open the link to sign in on Stremio.</p>
              </div>
            )}
            {state.phase === 'error'
              ? <p className="account-error" role="alert">{state.message}</p>
              : <p className="account-status" role="status">{state.phase === 'waiting' ? 'Waiting for Stremio…'
                  : state.phase === 'authorizing' ? 'Signing in…' : 'Creating sign-in link…'}</p>}
            <div className="account-actions">
              {state.phase === 'error' && <button className="control control--primary" type="button" onClick={retry}>Get a new link</button>}
              {currentLink && state.phase === 'waiting' && (
                <button className="control control--primary" type="button"
                  onClick={() => { void native.links.open(currentLink.link).catch((error: unknown) => setNotice(message(error))) }}>
                  Open sign-in link <ArrowUpRight size={16} aria-hidden="true" />
                </button>
              )}
            </div>
          </>
        )}
        {notice && <p className="account-error" role="alert">{notice}</p>}
      </div>
    </dialog>
  )
}

export function AccountIdentity({ account }: { account: StremioAccount }) {
  const [failedAvatar, setFailedAvatar] = useState<string>()
  return (
    <div className="account-identity">
      {account.avatar && account.avatar !== failedAvatar
        ? <img className="account-avatar" src={native.artworkUrl(account.avatar)} alt="" onError={() => setFailedAvatar(account.avatar)} />
        : <span className="account-avatar" aria-hidden="true">{initials(account)}</span>}
      <div className="account-identity-copy"><strong>{displayName(account)}</strong>{account.email && <span>{account.email}</span>}</div>
    </div>
  )
}
