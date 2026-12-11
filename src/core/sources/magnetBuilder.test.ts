import { expect, test } from 'vitest'
import { buildMagnet } from './magnetBuilder'

test('builds an info hash magnet with encoded trackers', () => {
  const magnet = buildMagnet(
    'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
    [
      'udp://tracker.example:1337/announce',
      'tracker:https://tracker.example/announce?x=1&y=2',
      'udp://tracker.example:1337/announce',
      'not a tracker',
    ],
  )

  expect(magnet.startsWith('magnet:?xt=urn:btih:abcdef0123456789abcdef0123456789abcdef01')).toBe(true)
  expect(magnet.match(/&tr=/g)).toHaveLength(2)
  expect(magnet).toContain('tr=udp%3A%2F%2Ftracker.example%3A1337%2Fannounce')
  expect(magnet).toContain('https%3A%2F%2Ftracker.example%2Fannounce%3Fx%3D1%26y%3D2')
  expect(magnet).not.toContain('not%20a%20tracker')
})

test('omits the tracker section when none are usable', () => {
  expect(buildMagnet('abcdef0123456789abcdef0123456789abcdef01', ['magnet:?xt=urn:btih:other']))
    .toBe('magnet:?xt=urn:btih:abcdef0123456789abcdef0123456789abcdef01')
})

test('rejects invalid hashes', () => {
  expect(() => buildMagnet('nope', [])).toThrow(/hash/i)
})
