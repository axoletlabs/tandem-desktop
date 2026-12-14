import {
  ArrowUpRight, Check, ChevronDown, ChevronRight, ChevronUp, Plus, Trash2, X,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { AddonManifest } from '../../core/models/stremio'
import {
  ADDON_HUB_TIMEOUT_MS, ADDON_HUB_URL, addonCapabilities, addonConfigureUrl, installedManifest,
  isCoreAddon, parseAddonHub,
} from '../../core/stremio/addonInstall'
import type { AddonHubEntry, InstalledAddon } from '../../core/stremio/addonInstall'
import { responseBody } from '../../core/stremio/httpTransport'
import { native } from '../../native'
import { Feedback } from '../components/Feedback'
import './collection.css'
import './addons.css'
import { openSheet } from '../components/sheet'

interface AddonsProps {
  addons: readonly InstalledAddon[]
  connected?: boolean
  onInstall: (url: string, signal: AbortSignal) => Promise<InstalledAddon>
  onRemove: (url: string) => void
  onEnable: (url: string, enabled: boolean) => void
  onMove: (url: string, up: boolean) => void
  syncError?: string
  onSync: () => void
}

const typeLabels: Record<string, string> = {
  movie: 'Movies',
  series: 'Series',
  all: 'Movies and series',
}

function typeLabel(type: string): string {
  return typeLabels[type] ?? type.charAt(0).toUpperCase() + type.slice(1)
}

function addonName(addon: InstalledAddon): string {
  const name = installedManifest(addon)?.name
  if (name !== undefined && name !== '') return name
  return addonHost(addon)
}

function addonHost(addon: InstalledAddon): string {
  try {
    return new URL(addon.transportUrl).hostname
  } catch {
    return 'Unknown addon'
  }
}

/** "Catalogs · Details · Movies, Series", or the transport when the manifest says nothing. */
function addonMeta(addon: InstalledAddon, manifest: AddonManifest | null): string {
  const parts: string[] = []
  const capabilities = addonCapabilities(addon)
  if (capabilities.length > 0) parts.push(capabilities.join(' · '))
  const types = manifest?.types.map(typeLabel) ?? []
  if (types.length > 0) parts.push(types.join(', '))
  return parts.join(' · ') || addonHost(addon)
}

/** "v3.0.14 · 6 catalogs · Movies, Series", the detail pane's one-line summary. */
function inspectorMeta(manifest: AddonManifest | null): string {
  const parts: string[] = []
  if (manifest !== null && manifest.version !== '') {
    parts.push(manifest.version.startsWith('v') ? manifest.version : `v${manifest.version}`)
  }
  if (manifest !== null && manifest.catalogs.length > 0) {
    const count = manifest.catalogs.length
    parts.push(`${count} ${count === 1 ? 'catalog' : 'catalogs'}`)
  }
  const types = manifest?.types.map(typeLabel) ?? []
  if (types.length > 0) parts.push(types.join(', '))
  return parts.join(' · ')
}

/** The addon manager: install, browse, enable, reorder, configure and remove. */
export function Addons({
  addons, connected = false, onInstall, onRemove, onEnable, onMove, syncError, onSync,
}: AddonsProps) {
  const [url, setUrl] = useState('')
  const [notice, setNotice] = useState<{ failed: boolean; message: string }>()
  const [busy, setBusy] = useState(false)
  const [remove, setRemove] = useState<InstalledAddon>()
  const [editing, setEditing] = useState(false)
  const reordering = editing && addons.length > 1
  const list = useRef<HTMLUListElement>(null)
  const positions = useRef(new Map<Element, number>())
  const [selectedUrl, setSelectedUrl] = useState<string>()
  const [hubOpen, setHubOpen] = useState(false)
  const request = useRef<AbortController | undefined>(undefined)

  useEffect(() => () => request.current?.abort(), [])

  // The desktop layout is a two-pane manager: the first addon is inspected until a row is picked.
  const selected = addons.find((addon) => addon.transportUrl === selectedUrl) ?? addons[0]
  const selectedIndex = selected === undefined
    ? -1
    : addons.findIndex((addon) => addon.transportUrl === selected.transportUrl)
  const selectedManifest = selected === undefined ? null : installedManifest(selected)
  const selectedName = selected === undefined ? '' : addonName(selected)
  const selectedMeta = inspectorMeta(selectedManifest)
  const selectedCapabilities = selected === undefined ? [] : addonCapabilities(selected)
  const enabledCount = addons.filter((addon) => addon.enabled).length

  function move(url: string, up: boolean) {
    if (list.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const row of Array.from(list.current.children)) {
        positions.current.set(row, row.getBoundingClientRect().top)
      }
    }
    setSelectedUrl(url)
    onMove(url, up)
  }

  useLayoutEffect(() => {
    for (const [row, before] of positions.current) {
      row.getAnimations().forEach((animation) => {
        if (animation.id === 'addon-move') animation.cancel()
      })
      const delta = before - row.getBoundingClientRect().top
      if (delta) row.animate([{ translate: `0 ${delta}px` }, { translate: '0 0' }],
        { id: 'addon-move', duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' })
    }
    positions.current.clear()
  }, [addons])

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
      setSelectedUrl(addon.transportUrl)
      setNotice({ failed: false, message: `${installedManifest(addon)?.name || 'Addon'} installed.` })
    } catch (reason) {
      if (!abort.signal.aborted) setNotice({ failed: true, message: reason instanceof Error ? reason.message : 'The addon could not install.' })
    } finally {
      if (!abort.signal.aborted) setBusy(false)
    }
  }

  function configure(addon: InstalledAddon) {
    void native.links.open(addonConfigureUrl(addon)).catch(() => {
      setNotice({ failed: true, message: 'The configuration page could not open.' })
    })
  }

  return (
    <section className="screen screen--full rail-page collection-page addons-page" aria-labelledby="addons-title">
      <div className="addons-content">
        <header className="addons-header">
          <h1 id="addons-title">Addons</h1>
          <p className="addons-subtitle">
            {connected ? 'Addon changes sync to your Stremio account.' : 'Addon changes stay on this device.'}
          </p>
        </header>

        <div className={selected === undefined ? 'addons-layout' : 'addons-layout addons-layout--split'}>
          <div className="addons-main">
            <form className="addon-install-card" onSubmit={(event) => { void install(event) }}>
              <label htmlFor="addon-url">Install from a URL</label>
              <div className="addon-install-controls">
                <input id="addon-url" className="room-field" type="text" inputMode="url" required
                  placeholder="https://addon.example/manifest.json" value={url}
                  onChange={(event) => {
                    setUrl(event.target.value)
                    if (notice !== undefined) setNotice(undefined)
                  }} />
                <button type="submit" className="control control--primary" disabled={busy}>
                  {busy ? 'Installing…' : 'Install addon'}
                </button>
              </div>
              {notice && (
                <p className={`addon-notice${notice.failed ? ' addon-notice--error' : ''}`}
                  role={notice.failed ? 'alert' : 'status'}>{notice.message}</p>
              )}
            </form>

            {syncError && (
              <div className="addon-sync-error" role="alert">
                <span>{syncError}</span>
                <button type="button" className="addon-quiet-action" onClick={onSync}>Retry sync</button>
              </div>
            )}

            <section className="addon-section" aria-labelledby="addon-installed-title">
              <div className="addon-section-head">
                <h2 id="addon-installed-title">Installed</h2>
                {addons.length > 0 && <span className="addon-enabled-count">{enabledCount} enabled</span>}
                {addons.length > 1 && (
                  <button type="button" className="addon-order-toggle" aria-pressed={reordering}
                    onClick={() => setEditing((current) => !current)}>
                    {reordering ? 'Done' : 'Reorder'}
                  </button>
                )}
              </div>

              {addons.length === 0
                ? <Feedback title="No addons installed" message="Install an addon to browse its catalogs or play its sources." />
                : (
                  <>
                    <ul ref={list} className="addon-list inset" aria-label="Installed addons">
                      {addons.map((addon, index) => {
                        const manifest = installedManifest(addon)
                        const name = addonName(addon)
                        const isSelected = selected?.transportUrl === addon.transportUrl
                        return (
                          <li className={`addon-row${isSelected ? ' is-selected' : ''}`} key={addon.transportUrl}>
                            <button type="button" className="addon-row-select" aria-pressed={isSelected}
                              onClick={() => setSelectedUrl(addon.transportUrl)}>
                              <AddonBadge name={name} logo={manifest?.logo} />
                              <span className="addon-row-copy">
                                <span className="addon-row-title">
                                  <strong className={addon.enabled ? undefined : 'addon-row-name--muted'}>{name}</strong>
                                  {manifest?.configurationRequired
                                    ? <span className="addon-chip addon-chip--warning">Setup needed</span>
                                    : isCoreAddon(addon.transportUrl) ? <span className="addon-chip">Built in</span> : null}
                                </span>
                                <span className="addon-row-meta">{addonMeta(addon, manifest)}</span>
                              </span>
                            </button>
                            <div className="addon-row-actions">
                              {reordering ? (
                                <>
                                  <button type="button" className="icon-button addon-icon-button"
                                    aria-label={`Move ${name} up`} disabled={index === 0}
                                    onClick={() => move(addon.transportUrl, true)}>
                                    <ChevronUp size={17} aria-hidden="true" />
                                  </button>
                                  <button type="button" className="icon-button addon-icon-button"
                                    aria-label={`Move ${name} down`} disabled={index === addons.length - 1}
                                    onClick={() => move(addon.transportUrl, false)}>
                                    <ChevronDown size={17} aria-hidden="true" />
                                  </button>
                                </>
                              ) : (
                                <>
                                  {(manifest?.configurable || manifest?.configurationRequired) && (
                                    <button type="button" className="icon-button addon-icon-button"
                                      aria-label={`Configure ${name}`} onClick={() => configure(addon)}>
                                      <ArrowUpRight size={17} aria-hidden="true" />
                                    </button>
                                  )}
                                  <input className="tandem-switch" type="checkbox" role="switch"
                                    aria-label={`Enable ${name}`} checked={addon.enabled}
                                    onChange={(event) => onEnable(addon.transportUrl, event.target.checked)} />
                                  <button type="button" className="icon-button addon-icon-button"
                                    aria-label={`Remove ${name}`} onClick={() => setRemove(addon)}>
                                    <Trash2 size={17} aria-hidden="true" />
                                  </button>
                                </>
                              )}
                            </div>
                          </li>
                        )
                      })}
                    </ul>
                    <p className="addon-list-note">
                      {reordering
                        ? 'Use the arrows to set the order. Sources and Discover rails follow it.'
                        : 'Select an addon for details. Sources and Discover rails follow this order.'}
                    </p>
                  </>
                )}
            </section>

            <button type="button" className="addon-community" onClick={() => setHubOpen(true)}>
              <Plus size={20} strokeWidth={1.8} aria-hidden="true" />
              <span className="addon-community-label">Browse community addons</span>
              <ChevronRight className="addon-community-chevron" size={16} aria-hidden="true" />
            </button>
          </div>

          {selected !== undefined && (
            <aside className="addon-inspector" aria-label={`${selectedName} details`}>
              <div className="addon-inspector-head" key={selected.transportUrl}>
                <AddonBadge name={selectedName} logo={selectedManifest?.logo} size="large" />
                <strong className="addon-inspector-title">
                  {selectedName}
                  <span className="addon-inspector-meta">{selectedMeta === '' ? 'Addon' : selectedMeta}</span>
                </strong>
              </div>

              {selectedManifest?.description && (
                <p className="addon-inspector-description">{selectedManifest.description}</p>
              )}

              {selectedCapabilities.length > 0 && (
                <div className="addon-chips">
                  {selectedCapabilities.map((capability) => (
                    <span className="addon-chip" key={capability}>{capability}</span>
                  ))}
                </div>
              )}

              {isCoreAddon(selected.transportUrl) && (
                <p className="addon-inspector-help">
                  Keep this built-in addon enabled unless another addon provides the same features.
                </p>
              )}
              {selectedManifest?.configurationRequired && (
                <p className="addon-inspector-help addon-inspector-help--warning">
                  This addon still needs its settings before it returns results.
                </p>
              )}

              <div className="addon-inspector-actions">
                <div className="addon-action-row">
                  <span className="addon-action-label">Status</span>
                  <span className="addon-action-value">{selected.enabled ? 'Enabled' : 'Disabled'}</span>
                </div>
                {(selectedManifest?.configurable || selectedManifest?.configurationRequired) && (
                  <button type="button" className="addon-action-row addon-action-row--accent"
                    onClick={() => configure(selected)}>
                    <span className="addon-action-label">Configure</span>
                    <ArrowUpRight size={16} aria-hidden="true" />
                  </button>
                )}
                <button type="button" className="addon-action-row" disabled={selectedIndex <= 0}
                  onClick={() => move(selected.transportUrl, true)}>
                  <ChevronUp size={16} aria-hidden="true" />
                  <span className="addon-action-label">Move up</span>
                </button>
                <button type="button" className="addon-action-row"
                  disabled={selectedIndex < 0 || selectedIndex >= addons.length - 1}
                  onClick={() => move(selected.transportUrl, false)}>
                  <ChevronDown size={16} aria-hidden="true" />
                  <span className="addon-action-label">Move down</span>
                </button>
                <button type="button" className="addon-action-row addon-action-row--danger"
                  onClick={() => setRemove(selected)}>
                  <Trash2 size={16} aria-hidden="true" />
                  <span className="addon-action-label">Remove addon from list</span>
                </button>
              </div>

              <p className="addon-transport">{addonHost(selected)}</p>
            </aside>
          )}
        </div>
      </div>

      {remove && (
        <RemoveAddon addon={remove} onCancel={() => setRemove(undefined)} onRemove={() => {
          if (addons.length <= 2) setEditing(false)
          setNotice(undefined)
          onRemove(remove.transportUrl)
          setRemove(undefined)
        }} />
      )}
      {hubOpen && (
        <CommunityAddonsSheet installed={addons.map((addon) => addon.transportUrl)}
          onInstall={onInstall} onClose={() => setHubOpen(false)} />
      )}
    </section>
  )
}

/** Logo tile with an initial fallback, shared by the installed list, the inspector and the hub. */
function AddonBadge({ name, logo, size }: { name: string; logo?: string | null; size?: 'large' }) {
  const [failedUrl, setFailedUrl] = useState<string>()
  const showImage = logo !== undefined && logo !== null && logo !== '' && logo !== failedUrl
  const initial = Array.from(name.trim())[0]?.toUpperCase() ?? 'A'
  return (
    <span className={`addon-badge${size === 'large' ? ' addon-badge--large' : ''}`} aria-hidden="true">
      {showImage
        ? <img src={native.artworkUrl(logo)} alt="" loading="lazy" decoding="async"
            onError={() => setFailedUrl(logo)} />
        : <span className="addon-badge-letter">{initial}</span>}
    </span>
  )
}

function RemoveAddon({ addon, onCancel, onRemove }: {
  addon: InstalledAddon
  onCancel: () => void
  onRemove: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const name = addonName(addon)
  useEffect(() => {
    const element = dialog.current
    openSheet(element)
    return () => element?.close()
  }, [])
  return (
    <dialog className="sheet collection-confirm" ref={dialog} aria-labelledby="remove-addon-title"
      onCancel={(event) => { event.preventDefault(); onCancel() }}
      onClick={(event) => { if (event.target === event.currentTarget) onCancel() }}>
      <div className="sheet-content">
        <div className="sheet-header">
          <h2 id="remove-addon-title">Remove {name}?</h2>
          <button className="icon-button" type="button" aria-label="Close removal" onClick={onCancel}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <p className="addon-remove-help">
          {isCoreAddon(addon.transportUrl)
            ? "Cinemeta and Torrentio are the app's baseline. Removing this one leaves a gap until another addon covers it."
            : 'The addon stops answering right away. You can add it again from its install link.'}
        </p>
        <div className="addon-remove-actions">
          <button className="control" type="button" onClick={onCancel}>Keep addon</button>
          <button className="control addon-danger" type="button" onClick={onRemove}>Remove addon</button>
        </div>
      </div>
    </dialog>
  )
}

type HubState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; entries: AddonHubEntry[] }

const hubFilters = [
  { value: 'all', label: 'All' },
  { value: 'movies', label: 'Movies' },
  { value: 'series', label: 'Series' },
] as const

/**
 * The community list. It is only mounted when the sheet opens, so the hub request happens on
 * that click and never on the Addons page itself.
 */
function CommunityAddonsSheet({ installed, onInstall, onClose }: {
  installed: readonly string[]
  onInstall: AddonsProps['onInstall']
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const installing = useRef<AbortController | undefined>(undefined)
  const [state, setState] = useState<HubState>({ phase: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'movies' | 'series'>('all')
  const [busy, setBusy] = useState<string>()
  const [notice, setNotice] = useState<string>()

  useEffect(() => {
    const element = dialog.current
    openSheet(element)
    return () => element?.close()
  }, [])

  useEffect(() => () => installing.current?.abort(), [])

  useEffect(() => {
    const abort = new AbortController()
    setState({ phase: 'loading' })
    void (async () => {
      try {
        const response = await native.http.execute(
          { url: ADDON_HUB_URL, method: 'GET', timeoutMs: ADDON_HUB_TIMEOUT_MS }, abort.signal,
        )
        abort.signal.throwIfAborted()
        setState({ phase: 'ready', entries: parseAddonHub(responseBody(response), []) })
      } catch (reason) {
        if (abort.signal.aborted) return
        setState({ phase: 'error', message: reason instanceof Error ? reason.message : "The community addon list couldn't load." })
      }
    })()
    return () => abort.abort()
  }, [attempt])

  const known = new Set(installed.map((url) => url.toLowerCase()))
  const entries = state.phase === 'ready' ? state.entries : []
  const needle = query.trim().toLowerCase()
  const shown = entries.filter((entry) => {
    const typeMatch = filter === 'all' || entry.types.includes('all') || entry.types.includes(filter === 'movies' ? 'movie' : 'series')
    const textMatch = needle === '' || entry.name.toLowerCase().includes(needle)
      || entry.description.toLowerCase().includes(needle)
    return typeMatch && textMatch
  })

  function retry() {
    setState({ phase: 'loading' })
    setAttempt((current) => current + 1)
  }

  async function add(entry: AddonHubEntry) {
    if (busy !== undefined) return
    const abort = new AbortController()
    installing.current = abort
    setBusy(entry.transportUrl)
    setNotice(undefined)
    try {
      await onInstall(entry.transportUrl, abort.signal)
    } catch (reason) {
      if (!abort.signal.aborted) setNotice(reason instanceof Error ? reason.message : 'The addon could not install.')
    } finally {
      if (!abort.signal.aborted) setBusy(undefined)
    }
  }

  return (
    <dialog className="sheet addon-hub-sheet" ref={dialog} aria-labelledby="addon-hub-title"
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="sheet-content">
        <div className="sheet-header">
          <h2 id="addon-hub-title">Community addons</h2>
          <button type="button" className="icon-button" aria-label="Close community addons" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <input className="room-field addon-hub-search" type="search" aria-label="Search addons"
          placeholder="Search addons" value={query}
          onChange={(event) => setQuery(event.target.value.slice(0, 60))} />

        {state.phase === 'loading' && <p className="addon-hub-status" role="status">Loading addons…</p>}

        {state.phase === 'error' && (
          <Feedback kind="error" title={state.message} action={{ label: 'Try again', run: retry }} />
        )}

        {state.phase === 'ready' && entries.length === 0 && (
          <Feedback title="No addons in the community list"
            message="The list is empty right now. Refresh to try again."
            action={{ label: 'Refresh', run: retry }} />
        )}

        {state.phase === 'ready' && entries.length > 0 && (
          <>
            <div className="addon-hub-toolbar">
              <div className="addon-hub-segments" role="group" aria-label="Filter community addons">
                {hubFilters.map(({ value, label }) => (
                  <button key={value} type="button" aria-pressed={filter === value}
                    onClick={() => setFilter(value)}>{label}</button>
                ))}
              </div>
              <span className="addon-hub-count">
                {shown.length === entries.length ? `${entries.length} ${entries.length === 1 ? "addon" : "addons"}` : `${shown.length} of ${entries.length}`}
              </span>
              <button type="button" className="addon-quiet-action" onClick={retry}>Refresh</button>
            </div>

            {shown.length === 0
              ? (
                <Feedback title="No addons match that search"
                  action={{ label: 'Clear', run: () => { setQuery(''); setFilter('all') } }} />
                )
              : (
                <ul className="addon-hub-list">
                  {shown.map((entry) => {
                    const added = known.has(entry.transportUrl.toLowerCase())
                    return (
                      <li className="addon-hub-row" key={entry.transportUrl}>
                        <AddonBadge name={entry.name} logo={entry.logo} />
                        <div className="addon-hub-copy">
                          <strong>{entry.name}</strong>
                          {entry.description !== '' && (
                            <span className="addon-hub-description">{entry.description}</span>
                          )}
                          {entry.types.length > 0 && (
                            <span className="addon-hub-types">{entry.types.map(typeLabel).join(', ')}</span>
                          )}
                        </div>
                        {added
                          ? (
                            <span className="addon-hub-added">
                              <Check size={15} aria-hidden="true" />Added
                            </span>
                            )
                          : (
                            <button type="button" className="control control--primary addon-hub-add"
                              disabled={busy !== undefined} onClick={() => { void add(entry) }}>
                              {busy === entry.transportUrl ? 'Adding…' : 'Add'}
                            </button>
                            )}
                      </li>
                    )
                  })}
                </ul>
                )}
          </>
        )}

        {notice && <p className="addon-notice addon-notice--error" role="alert">{notice}</p>}
      </div>
    </dialog>
  )
}
