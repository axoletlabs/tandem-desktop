import { ChevronRight } from 'lucide-react'
import type { DesktopUpdates, UpdateState } from '../../native/updates'
import { native } from '../../native'
import type { PwaController } from '../pwa/usePwa'
import { version as appVersion } from '../../../package.json' with { type: 'json' }

function downloadLabel(state: Extract<UpdateState, { phase: 'downloading' }>) {
  if (state.verifying) return 'Verifying signature…'
  if (state.total) return Math.floor(100 * state.received / state.total) + '%'
  return state.received ? (state.received / 1_000_000).toFixed(1) + ' MB' : 'Starting…'
}

export function UpdateRows({ updates, state, pwa, busy }: {
  updates?: DesktopUpdates
  state?: UpdateState
  pwa?: PwaController
  busy?: boolean
}) {
  const phase = state?.phase
  const canCheck = !phase || ['idle', 'later', 'current', 'error'].includes(phase)
  const webUpdates = !updates && Boolean(pwa?.enabled)
  return <>
    <div className="inset">
      <div className="settings-row"><span>Version</span><span className="settings-value">{appVersion}</span></div>
      {updates && (canCheck || phase === 'checking') && (
        <button className="settings-row" type="button" disabled={!canCheck || busy} onClick={() => { void updates.check() }}>
          <span>{phase === 'checking' ? 'Checking for updates…' : 'Check for updates'}</span>
          <ChevronRight className="settings-value" size={16} aria-hidden="true" />
        </button>
      )}
      {state?.phase === 'downloading' && (
        <div className="settings-row update-download">
          <span>Tandem {state.version}</span>
          <span className="settings-value" role={state.verifying ? 'status' : undefined}>{downloadLabel(state)}</span>
          {!state.verifying && state.total !== undefined && state.total > 0 && <progress aria-label="Update download" value={state.received} max={state.total} />}
        </div>
      )}
      {updates && state?.phase === 'ready' && (
        <div className="settings-row update-actions">
          <span>Tandem {state.version} is ready</span>
          <div>
            <button type="button" className="control" onClick={() => updates.later()}>Later</button>
            <button type="button" className="control control--primary" disabled={busy} onClick={() => { void updates.restart() }}>
              Restart to update
            </button>
          </div>
        </div>
      )}
      {webUpdates && pwa && !pwa.updateReady && (
        <button className="settings-row" type="button" disabled={pwa.checking} onClick={() => { void pwa.checkForUpdate() }}>
          <span>{pwa.checking ? 'Checking for updates…' : 'Check for updates'}</span>
          <ChevronRight className="settings-value" size={16} aria-hidden="true" />
        </button>
      )}
      {webUpdates && pwa?.updateReady && (
        <div className="settings-row update-actions">
          <span>A new version is ready</span>
          <div>
            <button type="button" className="control control--primary" disabled={busy} onClick={pwa.applyUpdate}>
              Reload to update
            </button>
          </div>
        </div>
      )}
      {webUpdates && pwa?.standalone && (
        <button className="settings-row" type="button" disabled={busy} onClick={pwa.reloadApp}>
          <span>Reload Tandem</span>
          <ChevronRight className="settings-value" size={16} aria-hidden="true" />
        </button>
      )}
    </div>
    {updates && <div className="settings-note update-note" role="status" aria-atomic="true">
      {phase === 'error'
        ? <>Update failed. Your version is unchanged. <button type="button" onClick={() => {
          void native.links.open('https://tandem.axolet.com/desktop/index.html').catch(() => undefined)
        }}>Download Tandem</button></>
        : phase === 'installing' ? 'Restarting Tandem…'
          : busy || phase === 'deferred' ? 'Updates resume after playback and rooms end.'
            : phase === 'current' ? 'Tandem is up to date.'
              : state?.phase === 'later' ? 'Update postponed. Check again whenever you’re ready.'
                : phase === 'ready' ? 'The update signature has been verified.'
                  : null}
    </div>}
    {webUpdates && pwa && (pwa.statusMessage || (pwa.updateReady && busy)) && (
      <div className="settings-note update-note" role="status" aria-atomic="true">
        {pwa.updateReady && busy ? 'Updates wait until playback and rooms end.' : pwa.statusMessage}
      </div>
    )}
  </>
}
