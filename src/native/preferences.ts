export interface Preferences {
  get(key: string): string | null
  set(key: string, value: string): void
  remove(key: string): void
}

export const localPreferences: Preferences = {
  get(key) {
    try { return window.localStorage.getItem(`tandem.${key}`) } catch { return null }
  },
  set(key, value) {
    try { window.localStorage.setItem(`tandem.${key}`, value) } catch { /* Persistence is optional. */ }
  },
  remove(key) {
    try { window.localStorage.removeItem(`tandem.${key}`) } catch { /* Persistence is optional. */ }
  },
}
