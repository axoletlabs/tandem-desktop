import { expect, test } from 'vitest'
import type { StreamSource } from '../models/stremio'
import { readSnapshot } from '../room/roomProtocol'
import { isHls, roomStreamError, sourceForRoom, sourceForStream, webPlaybackError, webStreamUnavailableReason } from './source'
import { bufferedRanges, displayTime, playbackCorrection } from './timeline'
import { defaultSubtitleStyle, readSubtitleStyle, subtitlePresets, webVtt } from './subtitles'

test('formats times and coalesces overlapping buffered intervals', () => {
  expect(displayTime(62.49)).toBe('1:02')
  expect(displayTime(3665)).toBe('1:01:05')
  expect(displayTime(Infinity)).toBe('0:00')
  expect(bufferedRanges([{ start: 5, end: 9 }, { start: 0, end: 6 }, { start: 12, end: 23 }], 15))
    .toEqual([{ start: 0, end: 9 }, { start: 12, end: 15 }])
})

test('applies Android drift thresholds and keeps seeks clear of the end marker', () => {
  expect(playbackCorrection(12, 1, 120, true, false)).toEqual({ seek: 12, rate: 1 })
  expect(playbackCorrection(12, 11.6, 120, true, false)).toEqual({ seek: undefined, rate: 1.03 })
  expect(playbackCorrection(12, 12.5, 120, true, false)).toEqual({ seek: undefined, rate: .97 })
  expect(playbackCorrection(120, 10, 120, false, false)).toEqual({ seek: 119.5, rate: 1 })
})

test('reads optional direct-stream headers and validates the URL and header lines', () => {
  const stream: StreamSource = {
    name: 'Fixture', title: '', description: null, infoHash: null, fileIdx: null,
    url: 'https://media.example/video.m3u8?x=1', sources: [],
    behaviorHints: { proxyHeaders: { request: { Referer: 'https://media.example/', bad: 'value\r\nHeader: value' } } },
  }
  expect(sourceForStream(stream)).toEqual({
    kind: 'direct', url: stream.url, headers: { Referer: 'https://media.example/' },
  })
  expect(isHls(stream.url ?? '')).toBe(true)
  expect(sourceForStream({ ...stream, url: 'javascript:alert(1)' })).toBeUndefined()
})

test('prefers a secure relay URL and rewrites LAN HTTP playback to the join address', () => {
  const snapshot = readSnapshot({ streamUrl: 'http://192.168.1.10:11473/0', infoHash: 'a'.repeat(40), fileIdx: 3 }, 0)
  const session = { phase: 'live', code: 'ABC123', port: 8987, participants: [], requests: [], pendingSince: 0 } as const
  expect(sourceForRoom(snapshot, { ...session, local: true, hostAddress: 'host.local', participants: [], requests: [] }))
    .toEqual({ kind: 'direct', url: 'http://host.local:11473/0' })
  expect(sourceForRoom(snapshot, { ...session, local: false, participants: [], requests: [] }))
    .toMatchObject({ kind: 'torrent', request: { fileIdx: 3 } })
})

test('a guest that cannot play a torrent reads the engine stream the host offers, over HTTPS only', () => {
  const session = { phase: 'live', code: 'ABC123', port: 8987, participants: [], requests: [], pendingSince: 0 } as const
  const relay = { ...session, local: false, participants: [], requests: [] }
  const engineUrl = 'https://tandem.axolet.com/engine/0123456789abcdef0123456789abcdef/media'
  const snapshot = readSnapshot({ infoHash: 'a'.repeat(40), fileIdx: 3, engineUrl }, 0)
  // A guest with an engine of its own keeps to the torrent, as the Android app does.
  expect(sourceForRoom(snapshot, relay)).toMatchObject({ kind: 'torrent', request: { fileIdx: 3 } })
  expect(sourceForRoom(snapshot, relay, true)).toEqual({ kind: 'direct', url: engineUrl })
  // Only a secure address: a relay room never plays plain HTTP.
  const insecure = readSnapshot({ infoHash: 'a'.repeat(40), engineUrl: engineUrl.replace('https:', 'http:') }, 0)
  expect(sourceForRoom(insecure, relay, true)).toMatchObject({ kind: 'torrent' })
  // A stream the host shares directly still comes first.
  const direct = readSnapshot({ infoHash: 'a'.repeat(40), streamUrl: 'https://media.example/film.mp4', engineUrl }, 0)
  expect(sourceForRoom(direct, relay, true)).toEqual({ kind: 'direct', url: 'https://media.example/film.mp4' })
})

test('shares progressive HTTP over LAN and accepts HTTPS playlists in either room', () => {
  expect(roomStreamError('http://media.example/video.mp4', true)).toBeUndefined()
  expect(roomStreamError('http://media.example/video.mp4', false)).toBe('Relay rooms need an HTTPS stream.')
  expect(roomStreamError('http://media.example/video.m3u8', true)).toBe('Use an HTTPS URL to share an HLS playlist.')
  expect(roomStreamError('https://media.example/video.m3u8', true)).toBeUndefined()
  expect(roomStreamError('https://media.example/video.m3u8', false)).toBeUndefined()
})

test('normalizes subtitle preferences and provides the four opaque-text presets', () => {
  expect(readSubtitleStyle('invalid')).toEqual(defaultSubtitleStyle)
  expect(readSubtitleStyle('{"scale":10,"foreground":"transparent","position":-5}')).toMatchObject({
    scale: 2, foreground: '#FFFFFF', position: 0,
  })
  expect(subtitlePresets.map(({ name }) => name)).toEqual(['Default', 'Cinema', 'High contrast', 'Minimal'])
  expect(subtitlePresets.every(({ style }) => /^#[0-9a-f]{6}$/i.test(style.foreground))).toBe(true)
})

test('converts an SRT cue to WebVTT without changing its text', () => {
  expect(webVtt('1\r\n00:00:01,100 --> 00:00:02,200\r\nHello!\r\n')).toBe(
    'WEBVTT\n\n1\n00:00:01.100 --> 00:00:02.200\nHello!\n',
  )
})

test('web playback policy rejects torrents and header-gated non-HLS sources with clear messages', () => {
  const direct: StreamSource = {
    name: 'Debrid 1080p', title: '', description: null, infoHash: null, fileIdx: null,
    url: 'https://debrid.example/movie.mp4', sources: [], behaviorHints: { cached: true },
  }
  const hlsHeaders: StreamSource = {
    ...direct, url: 'https://cdn.example/master.m3u8',
    behaviorHints: { proxyHeaders: { request: { Referer: 'https://cdn.example/' } } },
  }
  const mp4Headers: StreamSource = {
    ...direct, url: 'https://cdn.example/movie.mp4',
    behaviorHints: { proxyHeaders: { request: { Authorization: 'Bearer token' } } },
  }
  const torrent: StreamSource = { ...direct, url: null, infoHash: 'a'.repeat(40), sources: [] }

  const chromiumWeb = { torrents: false, allowHeaderHls: true }
  const safariWeb = { torrents: false, allowHeaderHls: false }
  const desktop = { torrents: true, allowHeaderHls: true }

  expect(webStreamUnavailableReason(direct, chromiumWeb)).toBeUndefined()
  expect(webStreamUnavailableReason(direct, safariWeb)).toBeUndefined()
  expect(webStreamUnavailableReason(torrent, chromiumWeb)).toBe('Torrent streams play in Tandem for Windows or Android.')
  expect(webStreamUnavailableReason(torrent, desktop)).toBeUndefined()
  expect(webStreamUnavailableReason(mp4Headers, chromiumWeb)).toContain('custom headers')
  expect(webStreamUnavailableReason(hlsHeaders, chromiumWeb)).toBeUndefined()
  expect(webStreamUnavailableReason(hlsHeaders, safariWeb)).toContain('HLS stream needs custom headers')
  expect(webPlaybackError({ kind: 'direct', url: 'https://debrid.example/stream.m3u8' }, safariWeb)).toBeUndefined()
})
