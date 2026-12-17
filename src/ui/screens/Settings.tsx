import {
  Check, ChevronLeft, ChevronRight, Cloud, Download, Info, Layers, MonitorSmartphone, Play, Power, RotateCcw,
  Subtitles, UserRound,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent } from 'react'
import { UpdateRows } from './UpdateRows'
import { ComputerPairPane, ComputerServerPane } from './Computer'
import type { UpdateState } from '../../native/updates'
import { readSubtitleStyle } from '../../core/playback/subtitles'
import { displayName, initials } from '../../core/stremio/account'
import type { StremioAccount } from '../../core/stremio/account'
import { native } from '../../native'
import { capabilitiesOf } from '../../native/types'
import { formatBytes } from '../pwa/usePwa'
import type { PwaController } from '../pwa/usePwa'
import { ChunkErrorBoundary } from '../components/ChunkErrorBoundary'
import { useTorrentsAvailable } from '../useTorrentsAvailable'
import { activationLine, sectionInView } from './settingsHelpers'
import { version as appVersion } from '../../../package.json' with { type: 'json' }
import './settings.css'

const LazySubtitleAppearance = lazy(() =>
  import('../player/SubtitleAppearance').then((module) => ({ default: module.SubtitleAppearance })),
)

type CacheState = 'idle' | 'clearing' | 'cleared' | 'error'

type CategoryId = 'account' | 'watching' | 'playback' | 'computer' | 'browsing' | 'storage' | 'startup' | 'updates' | 'about'

interface Category {
  id: CategoryId
  label: string
  Icon: LucideIcon
}

export function Settings({ account, onAccount, enabledAddons, onNavigate, update, pwa, busy }: {
  account?: StremioAccount
  onAccount: () => void
  enabledAddons: number
  onNavigate: (destination: 'library' | 'addons' | 'together') => void
  update?: UpdateState
  pwa?: PwaController
  busy?: boolean
}) {
  const [autoplay, setAutoplay] = useState(() => native.preferences.get('player-autoplay') !== 'off')
  const [player, setPlayer] = useState(() => native.preferences.get('player-backend') === 'webview' ? 'webview' : 'auto')
  const [appearance, setAppearance] = useState(false)
  const [subtitle, setSubtitle] = useState(() => readSubtitleStyle(native.preferences.get('subtitle-appearance')))
  const [cache, setCache] = useState<CacheState>('idle')
  const [launch, setLaunch] = useState<boolean>()
  const [changingLaunch, setChangingLaunch] = useState(false)
  const [launchError, setLaunchError] = useState<string>()
  const [category, setCategory] = useState<CategoryId>('account')
  const [paneOpen, setPaneOpen] = useState(false)
  const categoryButtons = useRef<Array<HTMLButtonElement | null>>([])
  const content = useRef<HTMLDivElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const appearanceTrigger = useRef<HTMLButtonElement>(null)
  const previousPaneOpen = useRef(false)
  const caps = capabilitiesOf(native)
  const torrents = useTorrentsAvailable()
  // Set while a picked category glides into view, so the scroll that follows
  // the pick cannot move the highlight on to a neighbour.
  const gliding = useRef(false)
  const glideTimer = useRef<number | undefined>(undefined)
  const startup = Boolean(native.window.launchAtLogin)
  const split = (query: string) => window.matchMedia(query).matches
  const computer = native.computerServer ? 'server' : native.computer ? 'phone' : undefined
  const categories = useMemo<readonly Category[]>(() => [
    { id: 'account', label: 'Stremio & library', Icon: UserRound },
    { id: 'watching', label: 'Watching', Icon: Subtitles },
    { id: 'playback', label: 'Playback engine', Icon: Play },
    ...(computer ? [{ id: 'computer' as const, label: 'Use my computer', Icon: MonitorSmartphone }] : []),
    { id: 'browsing', label: 'Browsing', Icon: Layers },
    { id: 'storage', label: 'Storage', Icon: Cloud },
    ...(startup ? [{ id: 'startup' as const, label: 'Startup', Icon: Power }] : []),
    { id: 'updates', label: 'Updates', Icon: Download },
    { id: 'about', label: 'About', Icon: Info },
  ], [startup, computer])
  const activeIndex = Math.max(0, categories.findIndex(({ id }) => id === category))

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

  // The glide ends on its own, and the reader can take the scroll back at any moment.
  useEffect(() => {
    const pane = content.current
    if (!pane) return
    const release = () => { gliding.current = false }
    pane.addEventListener('scrollend', release)
    pane.addEventListener('wheel', release, { passive: true })
    pane.addEventListener('pointerdown', release)
    pane.addEventListener('keydown', release)
    return () => {
      pane.removeEventListener('scrollend', release)
      pane.removeEventListener('wheel', release)
      pane.removeEventListener('pointerdown', release)
      pane.removeEventListener('keydown', release)
      window.clearTimeout(glideTimer.current)
    }
  }, [])

  // Below the split breakpoint the rail is replaced by the pane, so focus follows the change.
  useEffect(() => {
    if (previousPaneOpen.current === paneOpen) return
    previousPaneOpen.current = paneOpen
    if (!split('(max-width: 1039px)')) return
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
      await pwa?.refreshStorage()
      setCache('cleared')
    } catch {
      setCache('error')
    }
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
    if (!split('(min-width: 1040px)')) return
    const pane = content.current
    const section = document.getElementById(`settings-panel-${id}`)
    if (!pane || !section) return
    const top = pane.scrollTop + section.getBoundingClientRect().top - pane.getBoundingClientRect().top
    if (Math.abs(top - pane.scrollTop) < 1) return
    gliding.current = true
    window.clearTimeout(glideTimer.current)
    glideTimer.current = window.setTimeout(() => { gliding.current = false }, 1200)
    pane.scrollTo({
      top,
      behavior: split('(prefers-reduced-motion: reduce)') ? 'auto' : 'smooth',
    })
  }

  /** Follows the reader's own scrolling. The section at the top of the pane names the category. */
  function followScroll(pane: HTMLDivElement) {
    if (gliding.current || split('(max-width: 1039px)')) return
    const top = pane.getBoundingClientRect().top
    const active = sectionInView(
      categories.map(({ id }) => (document.getElementById(`settings-panel-${id}`)?.getBoundingClientRect().top ?? top) - top),
      pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1,
      activationLine(pane.clientHeight),
      pane.clientHeight / 2,
    )
    if (active >= 0) setCategory(categories[active].id)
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
          <ul className="settings-index-list" style={{ '--index-active': activeIndex } as CSSProperties}>
            <li className="settings-index-thumb" aria-hidden="true" />
            {categories.map(({ id, label, Icon }, index) => (
              <li key={id} className="settings-index-entry">
                <button
                  ref={(element) => { categoryButtons.current[index] = element }}
                  type="button"
                  className="settings-index-item"
                  aria-current={category === id ? 'true' : undefined}
                  aria-controls={`settings-panel-${id}`}
                  onClick={() => chooseCategory(id)}
                  onKeyDown={(event) => moveCategory(event, index)}
                >
                  <Icon className="settings-index-icon" size={18} strokeWidth={1.65} aria-hidden="true" />
                  <span className="settings-index-label">{label}</span>
                  {id === 'updates' && (update?.phase === 'ready' || pwa?.updateReady) && <span className="update-dot" aria-label="Update ready" />}
                  <ChevronRight className="settings-index-chevron" size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <div ref={content} className="settings-content" onScroll={(event) => followScroll(event.currentTarget)}>
          <button ref={backButton} type="button" className="settings-back" aria-label="Back to Settings" onClick={() => setPaneOpen(false)}>
            <ChevronLeft size={18} aria-hidden="true" />
            <span>Back</span>
          </button>

          <section className="settings-pane" id="settings-panel-account" aria-labelledby="settings-account"
            data-inactive={category !== 'account'}>
            <h2 id="settings-account">Stremio &amp; library</h2>
            <div className="inset">
              <button type="button" className="settings-row settings-row--account" onClick={onAccount}
                aria-labelledby="account-label account-value" aria-describedby="account-description">
                <span className="settings-account">
                  <AccountAvatar account={account} />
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
                <span>Library</span>
                <span className="settings-value">{account ? 'Stremio' : 'On device'}<ChevronRight size={16} aria-hidden="true" /></span>
              </button>
            </div>
          </section>

          <section className="settings-pane" id="settings-panel-watching" aria-labelledby="settings-watching"
            data-inactive={category !== 'watching'}>
            <h2 id="settings-watching">Watching</h2>
            <div className="inset">
              <button ref={appearanceTrigger} type="button" className="settings-row" onClick={() => {
                setSubtitle(readSubtitleStyle(native.preferences.get('subtitle-appearance')))
                setAppearance(true)
              }}>
                <span>Subtitle appearance</span>
                <span className="settings-value"><ChevronRight size={16} aria-hidden="true" /></span>
              </button>
              <button type="button" className="settings-row" onClick={() => onNavigate('together')}>
                <span>Watch together</span>
                <span className="settings-value"><ChevronRight size={16} aria-hidden="true" /></span>
              </button>
            </div>
          </section>

          <section className="settings-pane" id="settings-panel-playback" aria-labelledby="settings-playback"
            data-inactive={category !== 'playback'}>
            <h2 id="settings-playback">Playback engine</h2>
            <div className="inset">
              <div className="settings-row"><span>Torrent engine</span>
                <span className="settings-value">
                  {caps.torrents && caps.lanRooms
                    ? 'librqbit 9.1'
                    : native.computer
                      ? (torrents ? 'Your paired computer' : 'Pair a computer to use one')
                      : 'Available in the desktop app'}
                </span>
              </div>
              <label className="settings-row">
                <span>Start playback automatically</span>
                <input className="tandem-switch" type="checkbox" role="switch" checked={autoplay} onChange={(event) => {
                  const next = event.target.checked
                  setAutoplay(next)
                  native.preferences.set('player-autoplay', next ? 'on' : 'off')
                }} />
              </label>
              {caps.mpv && (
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

          {computer && (
            <section className="settings-pane" id="settings-panel-computer" aria-labelledby="settings-computer"
              data-inactive={category !== 'computer'}>
              <h2 id="settings-computer">Use my computer</h2>
              {computer === 'server' && native.computerServer && <ComputerServerPane server={native.computerServer} />}
              {computer === 'phone' && native.computer && <ComputerPairPane link={native.computer} />}
            </section>
          )}

          <section className="settings-pane" id="settings-panel-browsing" aria-labelledby="settings-browsing"
            data-inactive={category !== 'browsing'}>
            <h2 id="settings-browsing">Browsing</h2>
            <div className="inset">
              <button type="button" className="settings-row" onClick={() => onNavigate('addons')}>
                <span>Addons</span>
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
              {pwa?.enabled && pwa.storage && (
                <div className="settings-row">
                  <span>Browser storage</span>
                  <span className="settings-value">
                    {formatBytes(pwa.storage.usageBytes)} used{pwa.storage.persisted ? ' · Persistent' : ''}
                  </span>
                </div>
              )}
            </div>
            {caps.torrents && caps.lanRooms && <p className="settings-note">Temporary video files are removed when playback ends or Tandem closes.</p>}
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
            <UpdateRows updates={native.updater} state={update} pwa={pwa} busy={busy} />
          </section>

          <section className="settings-pane" id="settings-panel-about" aria-labelledby="settings-about"
            data-inactive={category !== 'about'}>
            <h2 id="settings-about">About</h2>
            <div className="inset">
              <div className="settings-row">
                <span className="settings-brand">
                  <img src={`${import.meta.env.BASE_URL}tandem.png`} width="40" height="40" alt="" />
                  <span className="settings-row-copy">
                    <span>Tandem</span>
                    <span className="settings-row-note">Open source under the MIT License</span>
                  </span>
                </span>
                <span className="settings-value">{appVersion}</span>
              </div>
              {pwa?.enabled && !pwa.standalone && pwa.canPromptInstall && (
                <button type="button" className="settings-row" onClick={() => { void pwa.install() }}>
                  <span>Install app</span>
                  <span className="settings-value settings-sign-in">Install<ChevronRight size={16} aria-hidden="true" /></span>
                </button>
              )}
              {pwa?.enabled && !pwa.standalone && !pwa.canPromptInstall && (pwa.iosSafari || pwa.iosOtherBrowser) && (
                <div className="settings-row">
                  <span className="settings-row-copy">
                    <span>Add to Home Screen</span>
                    <span className="settings-row-note">
                      {pwa.iosSafari
                        ? 'Tap Share in Safari, then Add to Home Screen.'
                        : 'Open this link in Safari, then tap Share and Add to Home Screen.'}
                    </span>
                  </span>
                </div>
              )}
            </div>
            <p className="settings-note">Tandem is independent of Stremio. Stremio is a trademark of its respective owner.</p>
          </section>
        </div>
      </div>

      {appearance && (
        <ChunkErrorBoundary title="Subtitle appearance" onClose={() => {
          setAppearance(false)
          appearanceTrigger.current?.focus()
        }}>
          <Suspense fallback={null}>
            <LazySubtitleAppearance style={subtitle} onChange={(next) => {
              setSubtitle(next)
              native.preferences.set('subtitle-appearance', JSON.stringify(next))
            }} onClose={() => {
              setAppearance(false)
              appearanceTrigger.current?.focus()
            }} />
          </Suspense>
        </ChunkErrorBoundary>
      )}
    </section>
  )
}

/** The signed-in account's picture, its initials when it has none, and a quiet figure when signed out. */
function AccountAvatar({ account }: { account?: StremioAccount }) {
  const [failedAvatar, setFailedAvatar] = useState<string>()
  return (
    <span className="settings-avatar" aria-hidden="true">
      {account?.avatar && account.avatar !== failedAvatar
        ? <img src={native.artworkUrl(account.avatar)} alt="" onError={() => setFailedAvatar(account.avatar)} />
        : account
          ? <span>{initials(account)}</span>
          : <UserRound size={20} strokeWidth={1.65} />}
    </span>
  )
}
