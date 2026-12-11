import { expect, test } from 'vitest'
import { DHT_ROUTERS, PUBLIC_TRACKERS } from './defaultTrackers'

test('publishes a deduplicated announce fallback list', () => {
  expect(PUBLIC_TRACKERS).toHaveLength(15)
  expect(new Set(PUBLIC_TRACKERS).size).toBe(PUBLIC_TRACKERS.length)
  for (const tracker of PUBLIC_TRACKERS) {
    expect(tracker).toMatch(/^(?:udp|https?):\/\/[^/\s]+/i)
  }
})

test('keeps the DHT router list used by engine snapshots', () => {
  expect(DHT_ROUTERS.split(',')).toEqual([
    'router.bittorrent.com:6881',
    'dht.transmissionbt.com:6881',
    'router.utorrent.com:6881',
    'dht.libtorrent.org:25401',
  ])
})
