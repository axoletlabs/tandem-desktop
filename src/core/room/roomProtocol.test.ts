import { expect, test } from 'vitest'
import { decodeFrame, encodeFrame, maxFrameChars, maxTrackers, readMovieRequest, readSnapshot, RoomWire } from './roomProtocol'

test('uses the Android handshake and heartbeat envelopes', () => {
  expect(encodeFrame(RoomWire.create('Ada', 'abc123'))).toBe('{"t":"create","name":"Ada","code":"ABC123"}')
  expect(RoomWire.create(' ')).toEqual({ t: 'create' })
  expect(RoomWire.join('abc123', 'Bo')).toEqual({ t: 'join', code: 'ABC123', name: 'Bo' })
  expect(RoomWire.ping()).toEqual({ t: 'ping' })
  expect(RoomWire.pong()).toEqual({ t: 'pong' })
})

test('preserves direct playback state and lets the server stamp its clock', () => {
  const snapshot = readSnapshot({
    t: 'state', title: 'Film', position: '12.5', playing: 'TRUE', at: '1765000000000',
    streamUrl: 'https://example.test/film.mp4', seq: 7,
  }, 0)
  expect(snapshot).toMatchObject({ playing: true, position: 12.5, at: 1765000000000 })
  expect(RoomWire.state(snapshot)).toEqual({
    t: 'state', infoHash: '', fileIdx: 0, title: 'Film', playing: true, position: 12.5,
    streamUrl: 'https://example.test/film.mp4', seq: 7,
  })
})

test('carries the engine stream a host offers its guests, and leaves it out when there is none', () => {
  const engineUrl = 'https://tandem.axolet.com/engine/0123456789abcdef0123456789abcdef/media'
  const snapshot = readSnapshot({ infoHash: 'a'.repeat(40), engineUrl }, 0)
  expect(snapshot.engineUrl).toBe(engineUrl)
  expect(RoomWire.state(snapshot)).toMatchObject({ infoHash: 'a'.repeat(40), engineUrl })
  const bare = readSnapshot({ infoHash: 'a'.repeat(40) }, 0)
  expect(bare.engineUrl).toBeUndefined()
  expect('engineUrl' in RoomWire.state(bare)).toBe(false)
})

test('caps trackers and preserves the terminal flag', () => {
  const trackers = Array.from({ length: 30 }, (_, index) => `udp://tracker.example/${index}`)
  const snapshot = readSnapshot({ trackers, end: true }, 250)
  expect(snapshot.at).toBe(250)
  expect(snapshot.trackers).toHaveLength(maxTrackers)
  expect(RoomWire.state({ ...snapshot, trackers })).toMatchObject({ end: true, trackers: trackers.slice(0, maxTrackers) })
})

test('round-trips a guest movie request and resolves it by server id', () => {
  const payload = { imdbId: 'tt0111161', title: 'Film', query: 'Film' }
  expect(RoomWire.request('client-1', 'movie', payload)).toEqual({ t: 'req', rid: 'client-1', kind: 'movie', payload })
  expect(readMovieRequest(payload)).toMatchObject(payload)
  expect(RoomWire.resolve('r1', true, 'Done')).toEqual({ t: 'resolve', id: 'r1', ok: true, message: 'Done' })
  expect(RoomWire.kick('g1')).toEqual({ t: 'kick', id: 'g1' })
})

test('drops oversized or malformed frames and lets callers ignore unknown fields', () => {
  expect(decodeFrame('[]')).toBeNull()
  expect(decodeFrame('null')).toBeNull()
  expect(decodeFrame('{')).toBeNull()
  expect(decodeFrame(`{"t":"state","title":"${'x'.repeat(maxFrameChars)}"}`)).toBeNull()
  expect(decodeFrame('{"t":"ping","extra":true}')).toEqual({ t: 'ping', extra: true })
})

test('room snapshots carry the shared file flags and progress only with the relay URL', () => {
  const fields = { browserPlayable: true, indexAtEnd: true, engineProgress: 0.73 }
  const state = readSnapshot({ ...fields, engineUrl: 'https://media.example/engine/some/media' }, 0)
  expect(readSnapshot(RoomWire.state(state), 0)).toMatchObject(fields)
  const unsupported = { ...state, browserPlayable: false, indexAtEnd: false }
  expect(RoomWire.state(unsupported)).toMatchObject({ browserPlayable: false, indexAtEnd: false })
  expect(RoomWire.state({ ...unsupported, engineUrl: undefined })).not.toHaveProperty('browserPlayable')
})
