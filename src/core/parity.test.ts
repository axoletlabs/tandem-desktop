import { expect, test } from 'vitest'
import addons from '../../tests/parity/addons.json'
import library from '../../tests/parity/library.json'
import room from '../../tests/parity/room.json'
import sources from '../../tests/parity/sources.json'
import { libraryItemInShelf, readLibraryRecord, WatchedBitfield, watchedKeyForVideoId } from './library/stremioLibrary'
import { readSnapshot, RoomWire } from './room/roomProtocol'
import { buildMagnet } from './sources/magnetBuilder'
import { indexSources } from './sources/sourceRanking'
import { parseCatalog, parseManifest, parseStreams, supportsResource } from './stremio/addonProtocol'

test('Android addon resource, prefix and extra rules', () => {
  const manifest = parseManifest(addons.baseUrl, JSON.stringify(addons.manifest))
  expect(manifest.baseUrl).toBe(addons.expectedBaseUrl)
  expect(manifest.catalogs[0].extraRequired).toEqual(addons.requiredExtras)
  expect(manifest.catalogs[0].extraSupported).toEqual(addons.supportedExtras)
  for (const { name, type, id, supported } of addons.resources) {
    expect(supportsResource(manifest, name, type, id)).toBe(supported)
  }
})

test('Android catalog fallback and first result per type and id', () => {
  const items = parseCatalog(JSON.stringify(addons.catalog), 'movie')
  expect(items.map(({ id, type, name, poster }) => ({ id, type, name, poster }))).toEqual(addons.expectedMoviesAndSeries)
})

test('Android source preference, deduplication and ranking', () => {
  const streams = parseStreams(JSON.stringify(sources.response))
  expect(indexSources(streams, sources.preferred).map(({ key }) => key)).toEqual(sources.rankedKeys)
})

test('Android magnet with ordered, deduplicated and escaped trackers', () => {
  const { infoHash, trackers, expected } = sources.magnet
  expect(buildMagnet(infoHash, trackers)).toBe(expected)
})

test('Android room handshake and relay-owned timestamps', () => {
  expect(RoomWire.create(room.name, room.code)).toEqual(room.create)
  expect(RoomWire.join(room.code, room.name)).toEqual(room.join)
  const snapshot = readSnapshot(room.received, 0)
  expect(snapshot.at).toBe(room.received.at)
  expect(RoomWire.state(snapshot)).toEqual(room.outgoing)
})

test('Android temporary library record retains episode progress off the shelf', () => {
  const row = readLibraryRecord(library.record)
  if (!row) throw new Error('Expected a library row')
  expect(libraryItemInShelf(row)).toBe(library.inLibrary)
  expect(row.state.timeOffset).toBe(library.resumeMs)
  expect(watchedKeyForVideoId(row.id, row.state.videoId)).toBe(library.resumeKey)
  expect(WatchedBitfield.decode(row.state.watched, library.episodes)).toEqual(new Set(library.watched))
})
