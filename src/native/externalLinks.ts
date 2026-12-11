import type { ExternalLinks } from './types'

function website(raw: string): URL {
  const url = URL.parse(raw)
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('This link is not a valid website address.')
  }
  return url
}

export const browserLinks: ExternalLinks = {
  open(raw) {
    try {
      window.open(website(raw).href, '_blank', 'noopener,noreferrer')
      return Promise.resolve()
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('The link could not open.'))
    }
  },
}

export const desktopLinks: ExternalLinks = {
  async open(raw) {
    const url = website(raw)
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
