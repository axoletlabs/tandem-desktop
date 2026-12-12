import {
  Bookmark, Check, ChevronLeft, ChevronRight, Cloud, Download, Info, Layers, Play, Power, RotateCcw,
  Subtitles, UserRound, Users,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import appPackage from '../../../package.json' with { type: 'json' }
import { readSubtitleStyle } from '../../core/playback/subtitles'
import { displayName } from '../../core/stremio/account'
import type { StremioAccount } from '../../core/stremio/account'
import { native } from '../../native'
import { SubtitleAppearance } from '../player/SubtitleAppearance'
import './settings.css'

type CacheState = 'idle' | 'clearing' | 'cleared' | 'error'

type CategoryId = 'account' | 'watching' | 'playback' | 'browsing' | 'storage' | 'startup' | 'updates' | 'about'

interface Category {
  id: CategoryId
  label: string
  Icon: LucideIcon
}

export function Settings({ account, onAccount, enabledAddons, onNavigate, onCheckUpdates }: {
  account?: StremioAccount
  onAccount: () => void
  enabledAddons: number
  onNavigate: (destination: 'library' | 'addons' | 'together') => void
  onCheckUpdates?: () => Promise<string>
}) {
  const [autoplay, setAutoplay] = useState(() => native.preferences.get('player-autoplay') !== 'off')
  const [player, setPlayer] = useState(() => native.preferences.get('player-backend') === 'webview' ? 'webview' : 'auto')
  const [appearance, setAppearance] = useState(false)
  const [subtitle, setSubtitle] = useState(() => readSubtitleStyle(native.preferences.get('subtitle-appearance')))
  const [cache, setCache] = useState<CacheState>('idle')
  const [checking, setChecking] = useState(false)
  const [update, setUpdate] = useState<string>()
  const [launch, setLaunch] = useState<boolean>()
  const [changingLaunch, setChangingLaunch] = useState(false)
  const [launchError, setLaunchError] = useState<string>()
  const [category, setCategory] = useState<CategoryId>('account')
  const [paneOpen, setPaneOpen] = useState(false)
  const categoryButtons = useRef<Array<HTMLButtonElement | null>>([])
  const content = useRef<HTMLDivElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const previousPaneOpen = useRef(false)
  const startup = Boolean(native.window.launchAtLogin)
  const categories = useMemo<readonly Category[]>(() => [
    { id: 'account', label: 'Stremio & library', Icon: UserRound },
    { id: 'watching', label: 'Watching', Icon: Subtitles },
    { id: 'playback', label: 'Playback engine', Icon: Play },
    { id: 'browsing', label: 'Browsing', Icon: Layers },
    { id: 'storage', label: 'Storage', Icon: Cloud },
    ...(startup ? [{ id: 'startup' as const, label: 'Startup', Icon: Power }] : []),
    { id: 'updates', label: 'Updates', Icon: Download },
    { id: 'about', label: 'About', Icon: Info },
  ], [startup])

  useEffect(() => {
    const login = native.window.launchAtLogin
    if (!login) return
    let active = true
    void login.isEnabled().then((enabled) => {
      if (active) setLaunch(enabled)
    }, () => {
      if (active) setLaunchError('Could not read the startup setting.')
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (cache !== 'cleared') return
    const timer = window.setTimeout(() => setCache('idle'), 2600)
    return () => window.clearTimeout(timer)
  }, [cache])

  // Below the split breakpoint the rail is replaced by the pane, so focus follows the change.
  useEffect(() => {
    if (previousPaneOpen.current === paneOpen) return
    previousPaneOpen.current = paneOpen
    if (!window.matchMedia('(max-width: 1039px)').matches) return
    if (paneOpen) {
      backButton.current?.focus()
    } else {
      const index = categories.findIndex((entry) => entry.id === category)
      if (index >= 0) categoryButtons.current[index]?.focus()
    }
  }, [paneOpen, category, categories])

  async function clearCache() {
    if (cache === 'clearing') return
    setCache('clearing')
    try {
      await native.catalogCache.clear()
      setCache('cleared')
    } catch {
      setCache('error')
    }
  }

  async function checkUpdates() {
    if (!onCheckUpdates) return
    setChecking(true)
    setUpdate(undefined)
    try { setUpdate(await onCheckUpdates()) }
    catch (error) { setUpdate(error instanceof Error ? error.message : 'Updates could not be checked.') }
    finally { setChecking(false) }
  }

  async function setStartup(enabled: boolean) {
    const login = native.window.launchAtLogin
    if (!login) return
    setChangingLaunch(true)
    setLaunchError(undefined)
    try {
      await login.setEnabled(enabled)
      setLaunch(enabled)
    } catch {
      setLaunchError('Could not change the startup setting.')
    } finally {
      setChangingLaunch(false)
    }
  }

  /** Selecting a category also opens the pane, which is the only view below the split breakpoint. */
  function chooseCategory(id: CategoryId) {
    setCategory(id)
    setPaneOpen(true)
    if (window.matchMedia('(min-width: 1040px)').matches) {
      const pane = content.current
      const section = document.getElementById(`settings-panel-${id}`)
      if (pane && section) {
        pane.scrollTop += section.getBoundingClientRect().top - pane.getBoundingClientRect().top
      }
    }
  }

  function moveCategory(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    if (event.key === 'ArrowDown') next = (index + 1) % categories.length
    else if (event.key === 'ArrowUp') next = (index - 1 + categories.length) % categories.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = categories.length - 1
    else return
    event.preventDefault()
    chooseCategory(categories[next].id)
    categoryButtons.current[next]?.focus()
  }

  const cacheValue = cache === 'clearing' ? 'Clearing…'
    : cache === 'error' ? 'Try again'
      : cache === 'cleared' ? 'Cleared' : 'Clear cache'
  const cacheIcon = cache === 'cleared'
    ? <Check className="settings-tick" size={16} aria-hidden="true" />
    : cache === 'error' ? <RotateCcw size={16} aria-hidden="true" /> : null

  return (
    <section className="screen rail-page settings-page" aria-labelledby="settings-title">
      <h1 id="settings-title">Settings</h1>

      <div className={`settings-layout${paneOpen ? ' is-pane-open' : ''}`}>
        <nav className="settings-index" aria-label="Settings categories">
          <ul className="settings-index-list">
            {categories.map(({ id, label, Icon }, index) => (
              <li key={id}>
                <button
                  ref={(element) => { categoryButtons.current[index] = element }}
                  type="button"
                  className="settings-index-item"
                  aria-current={category === id ? 'true' : undefined}
                  aria-controls={`settings-panel-${id}`}
                  onClick={() => chooseCategory(id)}
                  onKeyDown={(event) => moveCategory(event, index)}
                >
                  <span className="settings-index-icon"><Icon size={17} aria-hidden="true" /></span>
                  <span className="settings-index-label">{label}</span>
                  <ChevronRight className="settings-index-chevron" size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <div ref={content} className="settings-content" onScroll={(event) => {
          const pane = event.currentTarget
          if (window.matchMedia('(max-width: 1039px)').matches) return
          const top = pane.getBoundingClientRect().top
          const active = [...categories].reverse().find(({ id }) =>
            (document.getElementById(`settings-panel-${id}`)?.getBoundingClientRect().top ?? Infinity) <= top + 8)
          // Multiple sections can share the last scroll position.
          if (pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1) {
            const selected = document.getElementById(`settings-panel-${category}`)
            if (selected && selected.getBoundingClientRect().top >= top - 8) return
          }
          if (active) setCategory(active.id)
        }}>
          <button ref={backButton} type="button" className="settings-back" aria-label="Back to Settings" onClick={() => setPaneOpen(false)}>
            <ChevronLeft size={18} aria-hidden="true" />
            <span>Back</span>
          </button>

          <section className="settings-pane" id="settings-panel-account" aria-labelledby="settings-account"
            data-inactive={category !== 'account'}>
            <h2 id="settings-account">Stremio &amp; library</h2>
            <div className="inset">
              <button type="button" className="settings-row" onClick={onAccount}
                aria-labelledby="account-label account-value" aria-describedby="account-description">
                <span>
                  <UserRound size={18} aria-hidden="true" />
                  <span className="settings-row-copy">
                    <span id="account-label">Stremio account</span>
                    <span id="account-description" className="settings-row-note">Library and watched progress</span>
                  </span>
                </span>
                <span id="account-value" className={account ? 'settings-value' : 'settings-value settings-sign-in'}>
                  {account ? displayName(account) : 'Sign in'}
                  <ChevronRight size={16} aria-hidden="true" />
                </span>
              </button>
              <button type="button" className="settings-row" onClick={() => onNavigate('library')}>
                <span><Bookmark size={18} aria-hidden="true" />Library</span>
                <span className="settings-value">{account ? 'Stremio' : 'On device'}<ChevronRight size={16} aria-hidden="true" /></span>
              </button>
            </div>
          </section>

          <section className="settings-pane" id="settings-panel-watching" aria-labelledby="settings-watching"
            data-inactive={category !== 'watching'}>
            <h2 id="settings-watching">Watching</h2>
            <div className="inset">
              <button type="button" className="settings-row" onClick={() => {
                setSubtitle(readSubtitleStyle(native.preferences.get('subtitle-appearance')))
                setAppearance(true)
              }}>
                <span><Subtitles size={18} aria-hidden="true" />Subtitle appearance</span>
                <span className="settings-value"><ChevronRight size={16} aria-hidden="true" /></span>
              </button>
              <button type="button" className="settings-row" onClick={() => onNavigate('together')}>
                <span><Users size={18} aria-hidden="true" />Watch together</span>
                <span className="settings-value"><ChevronRight size={16} aria-hidden="true" /></span>
              </button>
            </div>
          </section>

          <section className="settings-pane" id="settings-panel-playback" aria-labelledby="settings-playback"
            data-inactive={category !== 'playback'}>
            <h2 id="settings-playback">Playback engine</h2>
            <div className="inset">
              <div className="settings-row"><span>Torrent engine</span>
                <span className="settings-value">{native.supportsLanRooms ? 'librqbit 9.1' : 'Available in the desktop app'}</span>
              </div>
              <label className="settings-row">
                <span>Start playback automatically</span>
                <input className="tandem-switch" type="checkbox" role="switch" checked={autoplay} onChange={(event) => {
                  const next = event.target.checked
                  setAutoplay(next)
                  native.preferences.set('player-autoplay', next ? 'on' : 'off')
                }} />
              </label>
              {native.supportsLanRooms && (
                <label className="settings-row">
                  <span>Video player</span>
                  <select className="control" value={player} onChange={(event) => {
                    const next = event.target.value === 'webview' ? 'webview' : 'auto'
                    setPlayer(next)
                    native.preferences.set('player-backend', next)
                  }}>
                    <option value="auto">Automatic</option>
                    <option value="webview">WebView</option>
                  </select>
                </label>
              )}
            </div>
          </section>

          <section className="settings-pane" id="settings-panel-browsing" aria-labelledby="settings-browsing"
            data-inactive={category !== 'browsing'}>
            <h2 id="settings-browsing">Browsing</h2>
            <div className="inset">
              <button type="button" className="settings-row" onClick={() => onNavigate('addons')}>
                <span><Layers size={18} aria-hidden="true" />Addons</span>
                <span className="settings-value">{enabledAddons} enabled<ChevronRight size={16} aria-hidden="true" /></span>
              </button>
            </div>
          </section>

          <section className="settings-pane" id="settings-panel-storage" aria-labelledby="settings-storage"
            data-inactive={category !== 'storage'}>
            <h2 id="settings-storage">Storage</h2>
            <div className="inset">
              <button type="button" className="settings-row" onClick={() => { void clearCache() }}
                disabled={cache === 'clearing'} aria-busy={cache === 'clearing'}>
                <span>Catalog cache</span>
                <span className="settings-value" aria-live="polite">{cacheIcon}{cacheValue}</span>
              </button>
            </div>
            {native.supportsLanRooms && <p className="settings-note">Temporary video files are removed when playback ends or Tandem closes.</p>}
            {cache === 'error' && <p className="settings-note settings-note--error" role="alert">Could not clear the catalog cache.</p>}
          </section>

          {startup && (
            <section className="settings-pane" id="settings-panel-startup" aria-labelledby="settings-startup"
              data-inactive={category !== 'startup'}>
              <h2 id="settings-startup">Startup</h2>
              <div className="inset">
                <label className="settings-row">
                  <span>Open Tandem at sign-in</span>
                  <input className="tandem-switch" type="checkbox" role="switch" checked={launch ?? false}
                    disabled={changingLaunch || launch === undefined} onChange={(event) => { void setStartup(event.target.checked) }} />
                </label>
              </div>
              {launchError && <p className="settings-note settings-note--error" role="alert">{launchError}</p>}
            </section>
          )}

          <section className="settings-pane" id="settings-panel-updates" aria-labelledby="settings-updates"
            data-inactive={category !== 'updates'}>
            <h2 id="settings-updates">Updates</h2>
            <div className="inset">
              <div className="settings-row"><span>Version</span><span className="settings-value">{appPackage.version}</span></div>
              {onCheckUpdates && <button className="settings-row" type="button" disabled={checking} onClick={() => { void checkUpdates() }}>
                <span>{checking ? 'Checking for updates…' : 'Check for updates'}</span>
                <span className="settings-value"><ChevronRight size={16} aria-hidden="true" /></span>
              </button>}
            </div>
            {update && <p className="settings-note" role="status">{update}</p>}
          </section>

          <section className="settings-pane" id="settings-panel-about" aria-labelledby="settings-about"
            data-inactive={category !== 'about'}>
            <h2 id="settings-about">About</h2>
            <div className="inset">
              <div className="settings-row">
                <span className="settings-brand"><img src="/tandem.png" width="28" height="28" alt="" />Tandem</span>
                <span className="settings-value">MIT licensed, will be open sourced</span>
              </div>
              <div className="settings-row">
                <span>Android reference</span>
                <span className="settings-value">0.1.50</span>
              </div>
            </div>
            <p className="settings-note">Tandem is independent of Stremio. Stremio is a trademark of its respective owner.</p>
          </section>
        </div>
      </div>

      {appearance && <SubtitleAppearance style={subtitle} onChange={(next) => {
        setSubtitle(next)
        native.preferences.set('subtitle-appearance', JSON.stringify(next))
      }} onClose={() => setAppearance(false)} />}
    </section>
  )
}
