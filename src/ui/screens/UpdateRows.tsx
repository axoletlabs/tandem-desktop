import { ChevronRight } from 'lucide-react'
import type { DesktopUpdates, UpdateState } from '../../native/updates'
import { native } from '../../native'
import { version as appVersion } from '../../../package.json' with { type: 'json' }

function downloadLabel(state: Extract<UpdateState, { phase: 'downloading' }>) {
  if (state.verifying) return 'Verifying signature…'
  if (state.total) return Math.floor(100 * state.received / state.total) + '%'
  return state.received ? (state.received / 1_000_000).toFixed(1) + ' MB' : 'Starting…'
}

export function UpdateRows({ updates, state, busy }: {
  updates?: DesktopUpdates
  state?: UpdateState
  busy?: boolean
}) {
  const phase = state?.phase
  const canCheck = !phase || ['idle', 'later', 'current', 'error'].includes(phase)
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
  </>
}
