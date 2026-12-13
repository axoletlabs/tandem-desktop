import type { VideoState } from '../playback/video'
import { libraryLimits } from './libraryStore'

export interface Checkpoint {
  positionMs: number
  durationMs: number
  finished: boolean
  sync: boolean
}

// TandemViewModel.saveProgressIfNeeded uses a time window. The separate 95%
// cutoff decides whether to offer Resume, never whether a title was watched.
export function playbackFinished(state: Pick<VideoState, 'position' | 'duration' | 'ended'>) {
  return state.duration > 0 && (state.ended ||
    Math.round(state.position * 1_000) >= Math.round(state.duration * 1_000) - libraryLimits.finishGraceMs)
}

// One instance per attached stream. Player state notifications already carry
// the clock, so paused players need no extra timer or recurring disk writes.
export function playbackCheckpoints() {
  let lastSave = -Infinity
  let lastPush = -Infinity
  let playing = false
  let finished = false
  let previous: Checkpoint | undefined

  return (state: VideoState, closing = false, now = performance.now()): Checkpoint | undefined => {
    if (finished || state.error || (!state.ready && !state.ended) || !(state.duration > 0)) return
    const force = closing || (playing && !state.playing && !state.buffering)
    if (!state.buffering) playing = state.playing
    finished = playbackFinished(state)
    const positionMs = Math.round(state.position * 1_000)
    const durationMs = Math.round(state.duration * 1_000)
    if (!finished) {
      // An opening snapshot can precede the native seek to a saved offset.
      if (!previous && positionMs < libraryLimits.minResumeMs && !force) return
      if (!force && now - lastSave < 8_000) return
      if (positionMs === previous?.positionMs && durationMs === previous.durationMs && (!force || previous.sync)) return
    }
    const sync = finished || force || positionMs < libraryLimits.minResumeMs || now - lastPush >= 60_000
    if (sync && positionMs >= libraryLimits.minResumeMs) lastPush = now
    lastSave = now
    previous = { positionMs, durationMs, finished, sync }
    return previous
  }
}
