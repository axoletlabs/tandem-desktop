import { expect, test } from 'vitest'
import { openingTimeline, startupRetry, startupStatus } from './startupStatus'

test('only a verified prefix advances the initial torrent status', () => {
  const status = { phase: 'ready' as const, progress: .9, peers: 1, downloadBytesPerSecond: 32000, verifiedBytes: 2400000 }
  expect(startupStatus(true, false)).toEqual({ stage: 'Finding peers', detail: [] })
  expect(startupStatus(true, false, status)).toEqual({
    stage: 'Downloading opening pieces', detail: ['1 peer', '2.4 MB downloaded', '32 KB/s'],
  })
  const head = { ...status, verifiedPrefixBytes: 1024 }
  expect(startupStatus(true, false, head).stage).toBe('Starting video')
  expect(startupStatus(true, true, head).stage).toBe('Buffering')
  expect(startupStatus(false, false)).toEqual({ stage: 'Opening video', detail: [] })
})

test('retry waits for a stalled load, never an active start', () => {
  expect(startupRetry(undefined, false, 80, 0)).toBe(false)
  expect(startupRetry(true, true, 80, 0)).toBe(false)
  expect(startupRetry(true, false, 24, 0)).toBe(false)
  expect(startupRetry(true, false, 25, 0)).toBe(true)
  expect(startupRetry(true, false, 59, 65536)).toBe(false)
  expect(startupRetry(true, false, 60, 65536)).toBe(true)
  expect(startupRetry(true, false, 25, 65536, 60)).toBe(true)
  expect(startupRetry(true, false, 3, 65536, 63)).toBe(false)
  expect(startupRetry(true, false, 0, 0)).toBe(false)
})

test('the opening timeline is inert and shows the real duration only once known', () => {
  expect(openingTimeline(false, 0)).toEqual({ disabled: true, end: '—' })
  expect(openingTimeline(false, 5400)).toEqual({ disabled: true, end: '1:30:00' })
  expect(openingTimeline(true, 0)).toEqual({ disabled: false, end: '—' })
  expect(openingTimeline(true, 90)).toEqual({ disabled: false, end: '1:30' })
})
