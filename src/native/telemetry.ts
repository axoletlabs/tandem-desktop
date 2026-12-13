import { playbackFinished } from '../core/library/playbackProgress'
import { invoke } from '@tauri-apps/api/core'
import app from '../../package.json' with { type: 'json' }
import { Telemetry } from '../core/telemetry'
import type { VideoController } from '../core/playback/video'
import type { PlayableTitle } from '../core/playback/source'
import type { WatchRoom } from '../core/room/watchRoom'

export function desktopTelemetry() {
  try {
    return new Telemetry({
      storage: window.localStorage,
      version: app.version,
      async device() {
        const { os, abi, gpu } = await invoke<{ os: string; abi: string; gpu: string | null }>('telemetry_device')
        return {
          os, abi, gpu: gpu ?? undefined, w: screen.width, h: screen.height,
          dpi: Math.round(96 * window.devicePixelRatio), l: navigator.language.split('-')[0],
        }
      },
      send: (batch) => invoke<boolean>('telemetry_send', { batch: JSON.stringify(batch) }),
    })
  } catch {
    // A profile may forbid storage. Do not invent a fresh ID on every launch.
    return undefined
  }
}

export function observeUsage(meter: Telemetry | undefined, room: WatchRoom) {
  if (!meter) return
  const foreground = () => meter.appForeground()
  const background = () => meter.appBackground()
  const visibility = () => document.hidden ? background() : foreground()
  const session = () => {
    const { phase, role } = room.getSession()
    meter.room(phase, role)
  }
  const unsubscribe = room.subscribe(session)
  session()
  visibility()
  document.addEventListener('visibilitychange', visibility)
  window.addEventListener('focus', foreground)
  window.addEventListener('blur', background)
  window.addEventListener('pagehide', background)
  return () => {
    unsubscribe()
    document.removeEventListener('visibilitychange', visibility)
    window.removeEventListener('focus', foreground)
    window.removeEventListener('blur', background)
    window.removeEventListener('pagehide', background)
  }
}

// TandemViewModel.countPlay compares the item/episode in memory across
// source changes. The meter receives only the media category.
const lastPlay = new WeakMap<Telemetry, string>()

export function observePlayback(meter: Telemetry | undefined, video: Pick<VideoController, 'getState' | 'subscribe'>, media: PlayableTitle['media']) {
  if (!meter) return
  let finished = false
  const sample = () => {
    const state = video.getState()
    meter.playerTick(state.ready && state.playing && !state.buffering && !state.ended && !state.error)
    if (!media || (!state.ready && !state.ended) || state.error) return
    const key = media.type + '/' + media.id
    if (lastPlay.get(meter) !== key) {
      lastPlay.set(meter, key)
      meter.play(media.type)
    }
    if (!finished && playbackFinished(state)) {
      finished = true
      meter.watched(media.type)
    }
  }
  const timer = window.setInterval(sample, 500)
  const unsubscribe = video.subscribe(() => {
    const { playing, ended, buffering } = video.getState()
    if (ended || buffering || !playing) sample()
  })
  return () => {
    window.clearInterval(timer)
    unsubscribe()
    sample()
    meter.playerTick(false)
  }
}
