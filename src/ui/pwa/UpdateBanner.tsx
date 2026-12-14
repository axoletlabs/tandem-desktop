import './pwa.css'

export function UpdateBanner({ onReload, onDismiss }: { onReload: () => void; onDismiss: () => void }) {
  return (
    <aside className="pwa-update-banner" role="status" aria-live="polite">
      <span>A new version is ready</span>
      <div className="pwa-update-actions">
        <button type="button" className="pwa-update-later" onClick={onDismiss}>Later</button>
        <button type="button" className="control control--primary pwa-update-reload" onClick={onReload}>Reload</button>
      </div>
    </aside>
  )
}
