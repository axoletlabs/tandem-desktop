import { displayTime } from '../../core/playback/timeline'
import { webFormatError } from '../../core/playback/source'
import type { BrowserFile, TorrentStatus } from '../../core/sources/torrentEngine'

export function browserFileError(file?: BrowserFile): string | undefined {
  return file?.browserPlayable === false ? webFormatError : undefined
}

export function indexWait(ready: boolean, file?: BrowserFile, progress?: number) {
  if (ready || !file?.indexAtEnd || file.browserPlayable === false) return
  const percent = progress !== undefined && Number.isFinite(progress)
    ? Math.floor(Math.max(0, Math.min(1, progress)) * 100) : undefined
  return {
    stage: "This file’s index sits at its end. Playback will start when the index is available.",
    detail: percent === undefined ? [] : [`${percent}% downloaded`],
  }
}

// Until the demuxer reports media time, describe downloaded bytes, never estimated seconds.
export function startupStatus(torrent: boolean, ready: boolean, status?: TorrentStatus) {
  const detail: string[] = []
  if (!torrent) return { stage: ready ? 'Buffering' : 'Opening video', detail }
  if (!status || status.phase === 'metadata') return { stage: 'Finding peers', detail }
  const { peers, downloadBytesPerSecond: rate, verifiedBytes = 0, verifiedPrefixBytes = 0 } = status
  if (peers > 0) detail.push(`${peers} ${peers === 1 ? 'peer' : 'peers'}`)
  if (verifiedBytes > 0) detail.push(`${(verifiedBytes / 1_000_000).toFixed(1)} MB downloaded`)
  if (rate > 0) detail.push(rate >= 1_000_000 ? `${(rate / 1_000_000).toFixed(1)} MB/s` : `${Math.ceil(rate / 1000)} KB/s`)
  const stage = ready ? 'Buffering'
    : verifiedPrefixBytes > 0 ? 'Starting video'
      : peers || verifiedBytes ? 'Downloading opening pieces' : 'Finding peers'
  return { stage, detail }
}

// StandaloneEngine.kt waits longer if peers are still sending data.
// Track the contiguous opening range, since bytes near EOF cannot satisfy it.
export function startupRetry(delayed: boolean | undefined, ready: boolean, stalledSeconds: number, rate: number, elapsed = stalledSeconds) {
  if (!delayed || ready) return false
  return stalledSeconds >= 25 && (rate < 64 * 1024 || elapsed >= 60)
}

// While the stream opens the timeline stays visible but inert. The end clock is a
// plain dash until the demuxer knows the real duration, then it shows that duration.
export function openingTimeline(ready: boolean, duration: number): { disabled: boolean; end: string } {
  const known = Number.isFinite(duration) && duration > 0
  return { disabled: !ready, end: known ? displayTime(duration) : '—' }
}
