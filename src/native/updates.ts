import app from '../../package.json' with { type: 'json' }
import { Channel, invoke } from '@tauri-apps/api/core'
import type { Preferences } from './preferences'
import { localPreferences } from './preferences'

interface Progress {
  version: string
  received: number
  total?: number
  verifying: boolean
}

export type UpdateState =
  | { phase: 'idle' | 'checking' | 'current' | 'error' | 'deferred' }
  | ({ phase: 'downloading' } & Progress)
  | { phase: 'ready' | 'installing' | 'later'; version: string }

export interface UpdateBridge {
  prepare(request: number, skip: string | null, onProgress: (progress: Progress) => void): Promise<string | null>
  discard(request: number): Promise<void>
  install(request: number): Promise<void>
}

const laterKey = 'update-later'
const intervalMs = 4 * 60 * 60 * 1_000

export class DesktopUpdates {
  private state: UpdateState = { phase: 'idle' }
  private listeners = new Set<() => void>()
  private busy = false
  private request = 0
  private timer?: ReturnType<typeof setTimeout>
  private manual = false

  constructor(private bridge: UpdateBridge, private preferences: Preferences) {}

  snapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private show(state: UpdateState) {
    this.state = state
    for (const listener of this.listeners) listener()
  }

  private schedule(ms: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.check(false) }, ms)
  }

  start() {
    if (this.state.phase === 'idle') this.schedule(5_000)
    return () => {
      if (this.state.phase === 'idle') clearTimeout(this.timer)
    }
  }

  setBusy(busy: boolean) {
    this.busy = busy
    const phase = this.state.phase
    if (busy && (phase === 'checking' || phase === 'downloading')) {
      this.discard()
      this.show({ phase: 'deferred' })
    }
    if (!busy && phase === 'deferred') void this.check(this.manual)
  }

  private discard() {
    const current = this.request++
    void this.bridge.discard(current).catch(() => undefined)
  }

  // A manual install can advance the app while leaving Later in WebView
  // storage. Only keep a dismissal for a future stable desktop release.
  private postponed() {
    const saved = this.preferences.get(laterKey)
    if (!saved) return null
    if (/^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/.test(saved)) {
      const current = app.version.split('.').map(Number)
      const parts = saved.split('.').map(Number)
      const first = parts.findIndex((value, i) => value !== current[i])
      if (first >= 0 && parts[first] > current[first]) return saved
    }
    this.preferences.remove(laterKey)
    return null
  }

  async check(manual = true) {
    const phase = this.state.phase
    if (phase === 'installing' || phase === 'checking' || phase === 'downloading' || phase === 'ready') return
    clearTimeout(this.timer)
    this.manual = manual
    if (this.busy) {
      this.show({ phase: 'deferred' })
      return
    }
    const request = ++this.request
    this.show({ phase: 'checking' })
    const skip = manual ? null : this.postponed()
    try {
      const version = await this.bridge.prepare(request, skip, (progress) => {
        if (request === this.request && ['checking', 'downloading'].includes(this.state.phase)) {
          this.show({ phase: 'downloading', ...progress })
        }
      })
      if (request !== this.request) return
      if (version || manual) this.preferences.remove(laterKey)
      if (version) {
        this.show({ phase: 'ready', version })
      } else {
        this.show(skip ? { phase: 'later', version: skip } : { phase: 'current' })
        this.schedule(intervalMs)
      }
    } catch {
      if (request !== this.request) return
      this.discard()
      this.show({ phase: 'error' })
      this.schedule(intervalMs)
    }
  }

  later() {
    if (this.state.phase !== 'ready') return
    const version = this.state.version
    this.preferences.set(laterKey, version)
    this.discard()
    this.show({ phase: 'later', version })
    this.schedule(intervalMs)
  }

  async restart() {
    if (this.busy || this.state.phase !== 'ready') return
    this.show({ phase: 'installing', version: this.state.version })
    try {
      await this.bridge.install(this.request)
    } catch {
      this.discard()
      this.show({ phase: 'error' })
      this.schedule(intervalMs)
    }
  }
}

export const desktopUpdates = new DesktopUpdates({
  prepare(request, skip, onProgress) {
    const progress = new Channel<Progress>()
    progress.onmessage = onProgress
    return invoke('update_prepare', { request, skip, progress })
  },
  discard: (request) => invoke('update_discard', { request }),
  install: (request) => invoke('update_install', { request }),
}, localPreferences)
