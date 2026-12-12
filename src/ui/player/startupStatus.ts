import { displayTime } from '../../core/playback/timeline'
import type { TorrentStatus } from '../../core/sources/torrentEngine'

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
