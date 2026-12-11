import { expect, test } from 'vitest'
import { PUBLIC_TRACKERS } from './defaultTrackers'
import { cleanTrackers, trackersWithDefaults } from './trackers'

test('strips the tracker prefix, trims and keeps allowed schemes once', () => {
  expect(cleanTrackers([
    ' udp://tracker.example:1/announce ',
    'tracker:https://tracker.example/announce',
    'UDP://TRACKER.EXAMPLE:2/announce',
    'udp://tracker.example:1/announce',
    '',
    'tracker:',
    'magnet:?xt=urn:btih:abc',
  ])).toEqual([
    'udp://tracker.example:1/announce',
    'https://tracker.example/announce',
    'UDP://TRACKER.EXAMPLE:2/announce',
  ])
})

test('puts addon trackers before the public defaults', () => {
  const trackers = trackersWithDefaults(['udp://tracker.example:1/announce', 'not a tracker'])
  expect(trackers[0]).toBe('udp://tracker.example:1/announce')
  expect(trackers.slice(1)).toEqual(PUBLIC_TRACKERS)
  expect(new Set(trackers).size).toBe(trackers.length)
})
