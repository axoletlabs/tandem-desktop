import { describe, expect, it } from 'vitest'

import type { Episode } from '../models/stremio'
import {
  LibraryStore,
  libraryLimits,
  librarySnapshotKey,
} from './libraryStore'
import type { LibraryPersistence } from './libraryStore'
import {
  WatchedBitfield,
  continueKey,
  episodeForVideoId,
  libraryItemInShelf,
  mediaIdForWatchedKey,
  mediaItemFromPreview,
  parseInstantMillis,
  progressKey,
  readLibraryRecord,
  watchedKeyForVideoId,
} from './stremioLibrary'
import type { ContinueItem, MediaItem } from './stremioLibrary'

class MemoryPersistence implements LibraryPersistence {
  readonly values = new Map<string, string>()

  read(key: string): string | null {
    return this.values.get(key) ?? null
  }

  write(key: string, value: string): void {
    this.values.set(key, value)
  }
}

const movie = (id: string, name = id): MediaItem => ({
  id, type: 'movie', name, poster: null, videos: [],
})

const episode = (mediaId: string, season: number, number: number): Episode => ({
  id: `${mediaId}:${season}:${number}`,
  title: `Episode ${number}`,
  season,
  episode: number,
  overview: null,
  thumbnail: null,
  released: null,
})

describe('stremioLibrary', () => {
  const episodes = Array.from({ length: 9 }, (_, index) => `tt2934286:1:${index + 1}`)

  it('decodesTheOfficialWatchedBitfieldVector', () => {
    // From stremio-watched-bitfield/src/lib.rs: episodes 1-5 watched, anchor 1:5.
    const watched = WatchedBitfield.decode('tt2934286:1:5:5:eJyTZwAAAEAAIA==', episodes)
    expect(watched).toEqual(new Set([
      'tt2934286:1:1',
      'tt2934286:1:2',
      'tt2934286:1:3',
      'tt2934286:1:4',
      'tt2934286:1:5',
    ]))
  })

  it('encodedBitfieldRoundTripsAndAnchorsOnTheLastWatchedEpisode', () => {
    const marked = new Set(['tt2934286:1:2', 'tt2934286:1:4'])
    const serialized = WatchedBitfield.encode(episodes, marked)
    expect(serialized).not.toBeNull()
    expect(serialized!.startsWith('tt2934286:1:4:4:')).toBe(true)
    expect(WatchedBitfield.decode(serialized, episodes)).toEqual(marked)
  })

  it('decodeToleratesAMismatchedOrMissingAnchor', () => {
    expect(WatchedBitfield.decode('tt2934286:1:5:5:eJyTZwAAAEAAIA==', [])).toEqual(new Set())
    expect(WatchedBitfield.decode('tt999:1:1:1:eJwTAAAAEQAR', episodes)).toEqual(new Set())
    expect(WatchedBitfield.decode(null, episodes)).toEqual(new Set())
    expect(WatchedBitfield.encode([], new Set())).toBeNull()
  })

  it('alignsABitfieldWrittenAgainstADifferentEpisodeList', () => {
    const shortList = ['tt2934286:1:3', 'tt2934286:1:4', 'tt2934286:1:5']
    const serialized = WatchedBitfield.encode(shortList, new Set(['tt2934286:1:3', 'tt2934286:1:5']))
    expect(WatchedBitfield.decode(serialized, episodes)).toEqual(new Set([
      'tt2934286:1:3',
      'tt2934286:1:5',
    ]))
    expect(WatchedBitfield.encode(shortList, new Set(['tt1:9:9']))).not.toBeNull()
    expect(WatchedBitfield.decode('tt2934286:1:5:not-base64', episodes)).toEqual(new Set())
  })

  it('watchedKeysFollowTheRoomKeyFormat', () => {
    expect(watchedKeyForVideoId('tt123', 'tt123:1:2')).toBe('tt123|S1E2')
    expect(watchedKeyForVideoId('tt123', 'tt123')).toBe('tt123|movie')
    expect(watchedKeyForVideoId('tt123', null)).toBe('tt123|movie')
    expect(watchedKeyForVideoId('tt123', 'tt123:0:2')).toBe('tt123|movie')
    expect(mediaIdForWatchedKey('tt123|S1E2')).toBe('tt123')
    expect(mediaIdForWatchedKey('tt123|movie')).toBe('tt123')
  })

  it('pullsTheLibraryItemShapeTheServerStores', () => {
    const item = readLibraryRecord(JSON.parse(`
      {
        "_id": "tt123",
        "name": "A Film",
        "type": "movie",
        "poster": "https://images.metahub.space/poster/medium/tt123/img",
        "removed": false,
        "temp": false,
        "_ctime": "2026-01-01T00:00:00Z",
        "_mtime": "2026-01-02T00:00:00Z",
        "customField": { "keptByTheServer": true },
        "state": {
          "lastWatched": "2026-01-02T00:00:00Z",
          "timeOffset": 600000,
          "duration": 5400000,
          "video_id": "tt123",
          "flaggedWatched": 0,
          "unknownStateField": 7
        }
      }
    `))
    expect(item).not.toBeNull()
    expect(item!.id).toBe('tt123')
    expect(item!.state.timeOffset).toBe(600_000)
    expect(item!.state.videoId).toBe('tt123')
    expect(libraryItemInShelf(item!)).toBe(true)
    expect(readLibraryRecord({ name: 'no id' })).toBeNull()
  })

  it('episodeResumePointsReopenTheRightEpisode', () => {
    const parsed = episodeForVideoId('tt123', 'tt123:2:5')
    expect(parsed).not.toBeNull()
    expect(parsed!.id).toBe('tt123:2:5')
    expect(parsed!.season).toBe(2)
    expect(parsed!.episode).toBe(5)
    expect(episodeForVideoId('tt123', 'tt123')).toBeNull()
  })

  it('parsesStremioTimestamps', () => {
    expect(parseInstantMillis('1970-01-01T00:00:00Z')).toBe(0)
    expect(parseInstantMillis('not a date')).toBeNull()
    expect(parseInstantMillis(null)).toBeNull()
  })

  it('buildsShelfRowsFromCatalogPreviews', () => {
    const item = mediaItemFromPreview({
      id: 'tt7', type: 'series', name: 'Show', poster: 'poster.jpg',
    }, [episode('tt7', 1, 1)])
    expect(item).toEqual({
      id: 'tt7', type: 'series', name: 'Show', poster: 'poster.jpg',
      videos: [episode('tt7', 1, 1)],
    })
  })
})

describe('LibraryStore', () => {
  it('exposesAnIdentityStableSnapshotAndNotifiesOnlyOnChange', () => {
    const store = new LibraryStore(new MemoryPersistence(), { now: () => 1_000 })
    let notifications = 0
    const unsubscribe = store.subscribe(() => {
      notifications += 1
    })
    const first = store.getSnapshot()
    expect(store.getSnapshot()).toBe(first)
    expect(notifications).toBe(0)

    store.changeLibraryMembership(movie('tt1'))
    expect(store.getSnapshot()).not.toBe(first)
    expect(store.getSnapshot()).toBe(store.getSnapshot())
    expect(notifications).toBe(1)

    store.changeLibraryMembership(movie('tt1'), true)
    expect(notifications).toBe(1)

    unsubscribe()
    store.markWatched('tt1|movie')
    expect(notifications).toBe(1)
  })

  it('persistsLibraryWatchedProgressEpisodesAndSourcesAsOneSnapshot', () => {
    const persistence = new MemoryPersistence()
    const store = new LibraryStore(persistence, { now: () => 500_000 })
    const show: MediaItem = { ...movie('tt1', 'Show'), type: 'series' }
    const videos = [1, 2, 3].map((number) => episode('tt1', 1, number))

    store.changeLibraryMembership(show)
    store.remember(show)
    store.rememberEpisodes('tt1', videos)
    store.markWatched('tt1|S1E2')
    store.saveProgress(show, videos[1], 40_000, 100_000)
    store.rememberSource('tt1|S1E2', 'addon.example')
    store.dismissContinueWatching('tt1|S1E2')

    expect([...persistence.values.keys()]).toEqual([librarySnapshotKey])

    const reloaded = new LibraryStore(persistence, { now: () => 600_000 })
    expect(reloaded.library().map((item) => item.id)).toEqual(['tt1'])
    expect(reloaded.watchedKeysFor('tt1')).toEqual(new Set(['tt1|S1E2']))
    expect(reloaded.entryFor('tt1', videos[1])?.positionMs).toBe(40_000)
    expect(reloaded.entryFor('tt1', videos[1])?.at).toBe(500_000)
    expect(reloaded.episodeIdsFor('tt1')).toEqual(videos.map((video) => video.id))
    expect(reloaded.lastSource('tt1|S1E2')).toBe('addon.example')
    expect(reloaded.getSnapshot().dismissed.has('tt1|S1E2')).toBe(true)
    expect(reloaded.continueWatching().rail).toEqual([])
  })

  it('survivesCorruptOrForeignSnapshotJson', () => {
    const corrupt = new MemoryPersistence()
    corrupt.write(librarySnapshotKey, '{ not json')
    expect(new LibraryStore(corrupt).library()).toEqual([])

    const foreign = new MemoryPersistence()
    foreign.write(librarySnapshotKey, JSON.stringify({ library: 'nope', watched: [1, 2], future: true }))
    const store = new LibraryStore(foreign)
    expect(store.library()).toEqual([])
    expect(store.watched()).toEqual(new Set())
  })

  it('appliesTheAndroidStoreCaps', () => {
    const store = new LibraryStore(new MemoryPersistence())
    const library = Array.from({ length: libraryLimits.library + 5 }, (_, index) => movie(`tt${index}`))
    const watched = new Set(Array.from({ length: libraryLimits.watched + 5 }, (_, index) => `tt${index}|movie`))
    const progress: ContinueItem[] = Array.from({ length: libraryLimits.continueItems + 5 }, (_, index) => ({
      item: movie(`tt${index}`),
      episode: null,
      positionMs: 20_000,
      durationMs: 100_000,
      at: index,
    }))

    store.replaceAll(library, watched, progress)

    expect(store.library()).toHaveLength(libraryLimits.library)
    expect(store.watched().size).toBe(libraryLimits.watched)
    expect(store.progress()).toHaveLength(libraryLimits.continueItems)
    expect(store.progress()[0]?.at).toBe(libraryLimits.continueItems + 4)
  })

  it('keepsResumePointsOnlyBetweenTheOpeningAndTheFinishGrace', () => {
    const store = new LibraryStore(new MemoryPersistence(), { now: () => 1_000 })
    store.saveProgress(movie('tt1'), null, libraryLimits.minResumeMs - 1, 100_000)
    expect(store.progress()).toEqual([])

    store.saveProgress(movie('tt1'), null, libraryLimits.minResumeMs, 100_000)
    expect(store.progress()).toHaveLength(1)
    expect(continueKey(store.progress()[0])).toBe(progressKey('tt1', null))

    store.saveProgress(movie('tt1'), null, 100_000 - libraryLimits.finishGraceMs, 100_000)
    expect(store.progress()).toEqual([])

    store.saveProgress(movie('tt1'), null, 100_000 - libraryLimits.finishGraceMs - 1, 100_000)
    expect(store.progress()).toHaveLength(1)
  })

  it('togglesAndMergesWatchedMarksWithoutLosingOrder', () => {
    const store = new LibraryStore(new MemoryPersistence())
    store.toggleWatched('tt1|movie')
    expect([...store.watched()]).toEqual(['tt1|movie'])
    store.toggleWatched('tt1|movie')
    expect(store.watched()).toEqual(new Set())

    store.markWatched('tt2|movie')
    store.markWatched('tt2|movie')
    store.addWatched(['tt3|S1E1', 'tt2|movie'])
    expect([...store.watched()]).toEqual(['tt2|movie', 'tt3|S1E1'])
    expect(store.watchedKeysFor('tt3')).toEqual(new Set(['tt3|S1E1']))
  })

  it('finishingTheNewestEpisodeDismissesTheSeriesCardButOlderOffsetsRemain', () => {
    const store = new LibraryStore(new MemoryPersistence(), { now: () => 1_000 })
    const show: MediaItem = { ...movie('tt1', 'Show'), type: 'series' }
    const first = episode('tt1', 1, 1)
    const latest = episode('tt1', 2, 1)

    store.saveProgress(show, first, 40_000, 100_000)
    store.saveProgress(show, latest, 30_000, 100_000)
    expect(store.continueWatching().rail).toHaveLength(1)

    store.finishProgress(continueKey(store.entryFor('tt1', latest)!))

    expect(store.entryFor('tt1', latest)).toBeNull()
    expect(store.entryFor('tt1', first)).not.toBeNull()
    expect(store.getSnapshot().dismissed.has(progressKey('tt1', first))).toBe(true)
  })
})
