import { invoke, isTauri } from '@tauri-apps/api/core'

type Stage = 'fonts-ready' | 'discover' | 'detail' | 'sources-open' | 'sources-ready'
  | 'source-chosen' | 'magnet-built' | 'magnet-built-1' | 'magnet-built-2' | 'subtitles-ready' | 'video-load'

let enabled = false

export function startTimings() {
  if (!isTauri()) return
  void invoke<boolean>('timing_mark', { stage: 'frontend' }).then((active) => {
    enabled = active
    if (!active) return
    const observer = new MutationObserver(() => {
      if (!document.querySelector('.discover button.poster')) return
      observer.disconnect()
      requestAnimationFrame(() => mark('discover'))
    })
    observer.observe(document.body, { childList: true, subtree: true })
    requestAnimationFrame(() => {
      void document.fonts.ready.then(() => mark('fonts-ready'))
    })
  }).catch(() => undefined)
}

export function mark(stage: Stage) {
  if (enabled) void invoke('timing_mark', { stage }).catch(() => undefined)
}
