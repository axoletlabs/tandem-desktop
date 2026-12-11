import type { Updates } from './types'

export const desktopUpdates: Updates = {
  async check() {
    const { check } = await import('@tauri-apps/plugin-updater')
    try {
      const update = await check()
      if (!update) return 'Tandem is up to date.'
      const version = update.version
      await update.close()
      return `Tandem ${version} is available.`
    } catch (error) {
      const detail = typeof error === 'string' ? error : error instanceof Error ? error.message : ''
      if (/endpoints|public key/i.test(detail)) return 'Updates are not configured for this build.'
      throw new Error('Could not check for updates. Try again.')
    }
  },
}
