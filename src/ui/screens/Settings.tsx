import { Check, ChevronRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import appPackage from '../../../package.json' with { type: 'json' }
import { readSubtitleStyle } from '../../core/playback/subtitles'
import { displayName } from '../../core/stremio/account'
import type { StremioAccount } from '../../core/stremio/account'
import { native } from '../../native'
import { SubtitleAppearance } from '../player/SubtitleAppearance'
import './settings.css'

export function Settings({ account, onAccount, onCheckUpdates }: {
  account?: StremioAccount
  onAccount: () => void
  onCheckUpdates?: () => Promise<string>
}) {
  const [autoplay, setAutoplay] = useState(() => native.preferences.get('player-autoplay') !== 'off')
  const [player, setPlayer] = useState(() => native.preferences.get('player-backend') === 'webview' ? 'webview' : 'auto')
  const [appearance, setAppearance] = useState(false)
  const [subtitle, setSubtitle] = useState(() => readSubtitleStyle(native.preferences.get('subtitle-appearance')))
  const [cleared, setCleared] = useState(false)
  const [checking, setChecking] = useState(false)
  const [update, setUpdate] = useState<string>()
  const [launch, setLaunch] = useState<boolean>()
  const [changingLaunch, setChangingLaunch] = useState(false)
  const [launchError, setLaunchError] = useState<string>()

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

  function clearCache() {
    void native.catalogCache.clear().then(() => setCleared(true))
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

  return (
    <section className="screen rail-page settings-page" aria-labelledby="settings-title">
      <h1 id="settings-title">Settings</h1>
      <section className="settings-group" aria-labelledby="settings-account">
        <h2 id="settings-account">Account</h2>
        <div className="inset">
          <button type="button" className="settings-row" onClick={onAccount}>
            <span>Stremio account</span>
            <span className="settings-value">{account ? displayName(account) : 'Sign in'}<ChevronRight size={16} aria-hidden="true" /></span>
          </button>
        </div>
      </section>
      <section className="settings-group" aria-labelledby="settings-engine">
        <h2 id="settings-engine">Engine</h2>
        <div className="inset">
          <div className="settings-row"><span>Torrent engine</span>
            <span className="settings-value">{native.supportsLanRooms ? 'librqbit 9.1' : 'Available in the desktop app'}</span>
          </div>
          <button type="button" className="settings-row" onClick={clearCache}>
            <span>Catalog cache</span>
            <span className="settings-value">{cleared ? <><Check size={16} aria-hidden="true" /> Cleared</> : 'Clear cache'}</span>
          </button>
        </div>
      </section>
      <section className="settings-group" aria-labelledby="settings-player">
        <h2 id="settings-player">Player</h2>
        <div className="inset">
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
      <section className="settings-group" aria-labelledby="settings-subtitles">
        <h2 id="settings-subtitles">Subtitles</h2>
        <div className="inset">
          <button type="button" className="settings-row" onClick={() => {
            setSubtitle(readSubtitleStyle(native.preferences.get('subtitle-appearance')))
            setAppearance(true)
          }}>
            <span>Subtitle appearance</span>
            <span className="settings-value"><ChevronRight size={16} aria-hidden="true" /></span>
          </button>
        </div>
      </section>
      {native.window.launchAtLogin && <section className="settings-group" aria-labelledby="settings-startup">
        <h2 id="settings-startup">Startup</h2>
        <div className="inset">
          <label className="settings-row">
            <span>Open Tandem at sign-in</span>
            <input className="tandem-switch" type="checkbox" role="switch" checked={launch ?? false}
              disabled={changingLaunch || launch === undefined} onChange={(event) => { void setStartup(event.target.checked) }} />
          </label>
        </div>
        {launchError && <p className="settings-note" role="alert">{launchError}</p>}
      </section>}
      <section className="settings-group" aria-labelledby="settings-updates">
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
      <section className="settings-group" aria-labelledby="settings-about">
        <h2 id="settings-about">About</h2>
        <div className="inset">
          <div className="settings-row">
            <span className="settings-brand"><img src="/tandem.png" width="28" height="28" alt="" />Tandem</span>
            <span className="settings-value">MIT licensed, will be open sourced</span>
          </div>
        </div>
        <p className="settings-note">Tandem is independent of Stremio. Stremio is a trademark of its respective owner.</p>
      </section>
      {appearance && <SubtitleAppearance style={subtitle} onChange={(next) => {
        setSubtitle(next)
        native.preferences.set('subtitle-appearance', JSON.stringify(next))
      }} onClose={() => setAppearance(false)} />}
    </section>
  )
}
