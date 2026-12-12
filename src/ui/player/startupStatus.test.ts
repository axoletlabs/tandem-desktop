import { expect, test } from 'vitest'
import { startupStatus } from './startupStatus'

test('only a verified prefix advances the initial torrent status', () => {
  const status = { phase: 'ready' as const, progress: .9, peers: 1, downloadBytesPerSecond: 32000, verifiedBytes: 2400000 }
  expect(startupStatus(true, false)).toEqual({ stage: 'Finding peers', detail: [] })
  expect(startupStatus(true, false, status)).toEqual({
    stage: 'Downloading opening pieces', detail: ['1 peer', '2.4 MB verified', '32 KB/s'],
  })
  const head = { ...status, verifiedPrefixBytes: 1024 }
  expect(startupStatus(true, false, head).stage).toBe('Starting video')
  expect(startupStatus(true, true, head).stage).toBe('Buffering')
  expect(startupStatus(false, false)).toEqual({ stage: 'Opening video', detail: [] })
})
