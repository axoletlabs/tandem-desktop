import { validateExternalUrl } from './browserPrimitives'
import type { ExternalLinks } from './types'
export { browserLinks } from './browserPrimitives'

export const desktopLinks: ExternalLinks = {
  async open(raw) {
    const url = validateExternalUrl(raw)
    const { openUrl } = await import('@tauri-apps/plugin-opener')
    await openUrl(url.href)
  },
  async subscribe(onOpen) {
    const { getCurrent, onOpenUrl } = await import('@tauri-apps/plugin-deep-link')
    let received = false
    const unlisten = await onOpenUrl((urls) => {
      received = true
      for (const url of urls) onOpen(url)
    })
    try {
      const current = await getCurrent()
      if (!received) for (const url of current ?? []) onOpen(url)
      return unlisten
    } catch (error) {
      unlisten()
      throw error
    }
  },
}
