import type { TorrentStatus } from '../../core/sources/torrentEngine'

// Until the demuxer reports media time, describe verified bytes, never estimated seconds.
export function startupStatus(torrent: boolean, ready: boolean, status?: TorrentStatus) {
  const detail: string[] = []
  if (!torrent) return { stage: ready ? 'Buffering' : 'Opening video', detail }
  if (!status || status.phase === 'metadata') return { stage: 'Finding peers', detail }
  const { peers, downloadBytesPerSecond: rate, verifiedBytes = 0, verifiedPrefixBytes = 0 } = status
  if (peers > 0) detail.push(`${peers} ${peers === 1 ? 'peer' : 'peers'}`)
  if (verifiedBytes > 0) detail.push(`${(verifiedBytes / 1_000_000).toFixed(1)} MB verified`)
  if (rate > 0) detail.push(rate >= 1_000_000 ? `${(rate / 1_000_000).toFixed(1)} MB/s` : `${Math.ceil(rate / 1000)} KB/s`)
  const stage = ready ? 'Buffering'
    : verifiedPrefixBytes > 0 ? 'Starting video'
      : peers || verifiedBytes ? 'Downloading opening pieces' : 'Finding peers'
  return { stage, detail }
}
