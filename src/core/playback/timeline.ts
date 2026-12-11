import type { TimeRange } from './video'

export function displayTime(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor(total / 60) % 60
  const tail = String(total % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${tail}` : `${minutes}:${tail}`
}

export function clampTime(seconds: number, duration: number): number {
  if (!Number.isFinite(seconds) || seconds < 0) return 0
  return Number.isFinite(duration) && duration > 0 ? Math.min(seconds, duration) : seconds
}

export function bufferedRanges(ranges: readonly TimeRange[], duration: number): TimeRange[] {
  const normalized = ranges.flatMap(({ start, end }) => {
    const from = clampTime(start, duration)
    const to = clampTime(end, duration)
    return to > from ? [{ start: from, end: to }] : []
  }).sort((a, b) => a.start - b.start)
  const merged: TimeRange[] = []
  for (const range of normalized) {
    const previous = merged.at(-1)
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end)
    else merged.push(range)
  }
  return merged
}

export function playbackCorrection(target: number, position: number, duration: number, playing: boolean, immediate: boolean) {
  // Native players treat a seek to the final half second as the end of playback.
  const limit = Number.isFinite(duration) && duration > 0 ? Math.max(0, duration - .5) : Infinity
  const desired = Math.min(clampTime(target, duration), limit)
  const drift = desired - position
  const threshold = immediate ? .25 : playing ? 5 : 2
  if (Math.abs(drift) > threshold) return { seek: desired, rate: 1 }
  const rate = playing && Math.abs(drift) >= .25 ? Math.min(1.03, Math.max(.97, 1 + drift / 4)) : 1
  return { seek: undefined, rate }
}
