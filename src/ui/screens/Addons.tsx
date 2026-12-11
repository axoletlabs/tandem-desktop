import { ArrowUpRight, Puzzle, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { addonCapabilities, addonConfigureUrl, installedManifest } from '../../core/stremio/addonInstall'
import type { InstalledAddon } from '../../core/stremio/addonInstall'
import { native } from '../../native'
import { Feedback } from '../components/Feedback'
import './collection.css'

interface AddonsProps {
  addons: readonly InstalledAddon[]
  onInstall: (url: string, signal: AbortSignal) => Promise<InstalledAddon>
  onRemove: (url: string) => void
  onEnable: (url: string, enabled: boolean) => void
  syncError?: string
  onSync: () => void
}

export function Addons({ addons, onInstall, onRemove, onEnable, syncError, onSync }: AddonsProps) {
  const [url, setUrl] = useState('')
  const [notice, setNotice] = useState<{ failed: boolean; message: string }>()
  const [busy, setBusy] = useState(false)
  const [remove, setRemove] = useState<InstalledAddon>()
  const request = useRef<AbortController | undefined>(undefined)

  useEffect(() => () => request.current?.abort(), [])

  async function install(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const abort = new AbortController()
    request.current = abort
    setBusy(true)
    setNotice(undefined)
    try {
      const addon = await onInstall(url, abort.signal)
      if (abort.signal.aborted) return
      setUrl('')
      setNotice({ failed: false, message: `${installedManifest(addon)?.name || 'Addon'} installed.` })
    } catch (reason) {
      if (!abort.signal.aborted) setNotice({ failed: true, message: reason instanceof Error ? reason.message : 'The addon could not install.' })
    } finally {
      if (!abort.signal.aborted) setBusy(false)
    }
  }

  return (
    <section className="screen rail-page collection-page" aria-labelledby="addons-title">
      <h1 id="addons-title">Addons</h1>
      <form className="addon-install" onSubmit={(event) => { void install(event) }}>
        <label htmlFor="addon-url">Install from a URL</label>
        <div className="addon-install-controls">
          <input id="addon-url" className="room-field" type="text" inputMode="url" required
            placeholder="https://addon.example/manifest.json" value={url}
            onChange={(event) => { setUrl(event.target.value); setNotice(undefined) }} />
          <button type="submit" className="control control--primary" disabled={busy}>{busy ? 'Installing…' : 'Install addon'}</button>
        </div>
        {notice && <p className={notice.failed ? 'collection-error' : 'collection-note'} role={notice.failed ? 'alert' : 'status'}>{notice.message}</p>}
      </form>
      {syncError && <p className="collection-error" role="alert">{syncError} <button type="button" className="control" onClick={onSync}>Retry sync</button></p>}
      {addons.length === 0
        ? <Feedback title="No addons installed" message="Install an addon to browse its catalogs or play its sources." />
        : <ul className="addon-list inset" aria-label="Installed addons">
            {addons.map((addon) => {
              const manifest = installedManifest(addon)
              const name = manifest?.name || new URL(addon.transportUrl).hostname
              return (
                <li key={addon.transportUrl}>
                  <Puzzle size={20} strokeWidth={1.6} aria-hidden="true" />
                  <div className="addon-copy">
                    <strong>{name}</strong>
                    <span>{addonCapabilities(addon).join(' · ') || 'Manifest unavailable'}</span>
                  </div>
                  {manifest?.configurable && (
                    <button className="icon-button" type="button" aria-label={`Configure ${name}`}
                      onClick={() => { void native.links.open(addonConfigureUrl(addon)).catch(() =>
                        setNotice({ failed: true, message: 'The configuration page could not open.' })) }}>
                      <ArrowUpRight size={17} aria-hidden="true" />
                    </button>
                  )}
                  <input className="tandem-switch" type="checkbox" role="switch" aria-label={`Enable ${name}`}
                    checked={addon.enabled} onChange={(event) => onEnable(addon.transportUrl, event.target.checked)} />
                  <button className="icon-button" type="button" aria-label={`Remove ${name}`} onClick={() => setRemove(addon)}>
                    <Trash2 size={17} aria-hidden="true" />
                  </button>
                </li>
              )
            })}
          </ul>}
      {remove && (
        <RemoveAddon addon={remove} onCancel={() => setRemove(undefined)} onRemove={() => {
          onRemove(remove.transportUrl)
          setRemove(undefined)
        }} />
      )}
    </section>
  )
}

function RemoveAddon({ addon, onCancel, onRemove }: { addon: InstalledAddon; onCancel: () => void; onRemove: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const name = installedManifest(addon)?.name || addon.transportUrl
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return (
    <dialog className="sheet collection-confirm" ref={dialog} aria-labelledby="remove-addon-title"
      onCancel={(event) => { event.preventDefault(); onCancel() }}
      onClick={(event) => { if (event.target === event.currentTarget) onCancel() }}>
      <div className="sheet-content">
        <div className="sheet-header">
          <h2 id="remove-addon-title">Remove {name}?</h2>
          <button className="icon-button" type="button" aria-label="Close removal" onClick={onCancel}><X size={18} aria-hidden="true" /></button>
        </div>
        <div className="account-actions">
          <button className="control" type="button" onClick={onCancel}>Keep addon</button>
          <button className="control account-danger" type="button" onClick={onRemove}>Remove addon</button>
        </div>
      </div>
    </dialog>
  )
}
