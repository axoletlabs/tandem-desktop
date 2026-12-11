import { describe, expect, it } from 'vitest'

import type { Episode } from '../models/stremio'
import { LibraryStore } from './libraryStore'
import type { LibraryPersistence } from './libraryStore'
import { StremioSync } from './stremioSync'
import type { StremioLibraryRecord, StremioLibrarySyncClient } from './stremioSync'
import {
  WatchedBitfield,
  continueKey,
  mediaIdForWatchedKey,
  progressKey,
} from './stremioLibrary'
import type { MediaItem } from './stremioLibrary'

type Account = { token: string }

class MemoryPersistence implements LibraryPersistence {
  readonly values = new Map<string, string>()

  read(key: string): string | null {
    return this.values.get(key) ?? null
  }

  write(key: string, value: string): void {
    this.values.set(key, value)
  }
}

class FakeClient implements StremioLibrarySyncClient<Account> {
  records: StremioLibraryRecord[] = []
  readonly pushes: StremioLibraryRecord[][] = []
  failures = 0

  libraryItems(): Promise<readonly StremioLibraryRecord[]> {
    return Promise.resolve(this.records)
  }

  pushLibraryItems(_account: Account, records: readonly StremioLibraryRecord[]): Promise<void> {
    void _account
    if (this.failures > 0) {
      this.failures -= 1
      return Promise.reject(new Error('offline'))
    }
    this.pushes.push(records.map((record) => structuredClone(record)))
    return Promise.resolve()
  }
}

const movie = (id: string, name = id): MediaItem => ({
  id, type: 'movie', name, poster: null, videos: [],
})

const show = (id: string, name = id): MediaItem => ({
  id, type: 'series', name, poster: null, videos: [],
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

function record(id: string, overrides: StremioLibraryRecord = {}): StremioLibraryRecord {
  return {
    _id: id,
    name: 'Remote Name',
    type: 'movie',
    poster: null,
    posterShape: 'poster',
    removed: false,
    temp: false,
    _ctime: '2026-01-01T00:00:00.000Z',
    _mtime: '2026-01-02T00:00:00.000Z',
    state: {},
    ...overrides,
  }
}

function setup(now = Date.parse('2026-03-01T00:00:00.000Z')) {
  const client = new FakeClient()
  const store = new LibraryStore(new MemoryPersistence(), { now: () => now })
  const sync = new StremioSync(client, store, { now: () => now })
  return { client, store, sync, account: { token: 'token' } }
}

function stateOf(raw: StremioLibraryRecord): Record<string, unknown> {
  return raw.state as Record<string, unknown>
}

describe('StremioSync pull', () => {
  it('routinePullLetsTheAccountWinAndAppliesTombstones', async () => {
    const { client, store, sync, account } = setup()
    store.changeLibraryMembership(movie('tt1'))
    store.changeLibraryMembership(movie('tt2'))
    store.markWatched('tt1|movie')
    store.markWatched('tt2|movie')
    store.markWatched('tt9|movie')
    store.saveProgress(movie('tt1'), null, 60_000, 600_000)
    store.saveProgress(movie('tt2'), null, 60_000, 600_000)

    client.records = [
      record('tt2', { removed: true }),
      record('tt3', { name: 'Third', _ctime: '2026-02-01T00:00:00.000Z' }),
      record('tt1', { state: { flaggedWatched: 0, timeOffset: 0, duration: 0 } }),
    ]

    const merged = await sync.pull(account)

    expect(merged.library.map((item) => item.id)).toEqual(['tt3', 'tt1'])
    expect(merged.library[0]?.name).toBe('Third')
    expect(merged.titles).toBe(2)
    expect(store.isInLibrary('tt2')).toBe(false)
    expect(store.watchedKeysFor('tt2')).toEqual(new Set())
    expect(store.entryFor('tt2', null)).toBeNull()
    expect(store.watched().has('tt1|movie')).toBe(false)
    expect(store.entryFor('tt1', null)).toBeNull()
    // A mark for a title the account never saw was made here and is waiting to be uploaded.
    expect(store.watched()).toEqual(new Set(['tt9|movie']))
    expect(merged.watchedTitles).toBe(1)
  })

  it('firstSignInKeepLocalKeepsAndUploadsOfflineMarksAndResumePoints', async () => {
    const { client, store, sync, account } = setup()
    store.changeLibraryMembership(movie('tt1'))
    store.remember(movie('tt4', 'Four'))
    store.markWatched('tt1|movie')
    store.markWatched('tt4|movie')
    store.saveProgress(movie('tt1'), null, 60_000, 600_000)

    client.records = [record('tt1', { state: { flaggedWatched: 0, timeOffset: 0, duration: 0 } })]

    const merged = await sync.pull(account, { keepLocal: true })

    expect(merged.watched).toEqual(new Set(['tt1|movie', 'tt4|movie']))
    expect(store.entryFor('tt1', null)?.positionMs).toBe(60_000)

    await expect(sync.pushAll(account)).resolves.toBe(2)

    const pushed = client.pushes.flat()
    const pushedMovie = pushed.find((candidate) => candidate._id === 'tt1')
    expect(pushedMovie).toBeDefined()
    expect(pushedMovie!.removed).toBe(false)
    expect(pushedMovie!.temp).toBe(false)
    expect(stateOf(pushedMovie!).flaggedWatched).toBe(1)
    expect(stateOf(pushedMovie!).timeOffset).toBe(60_000)
    expect(stateOf(pushedMovie!).duration).toBe(600_000)

    const pushedMarkOnly = pushed.find((candidate) => candidate._id === 'tt4')
    expect(pushedMarkOnly).toBeDefined()
    expect(pushedMarkOnly!.temp).toBe(true)
    expect(stateOf(pushedMarkOnly!).flaggedWatched).toBe(1)
  })

  it('alignsAnUnalignedWatchedBitfieldAndDropsStaleLocalMarks', async () => {
    const { client, store, sync, account } = setup()
    store.rememberEpisodes('tt9', [1, 2, 3, 4, 5, 6, 7, 8, 9].map((number) => episode('tt9', 1, number)))
    store.markWatched('tt9|S1E9')

    // Written by a client whose list started at episode 3: the anchor must shift the bits.
    const serialized = WatchedBitfield.encode(
      ['tt9:1:3', 'tt9:1:4', 'tt9:1:5'],
      new Set(['tt9:1:3', 'tt9:1:5']),
    )
    expect(serialized).not.toBeNull()
    client.records = [record('tt9', { type: 'series', state: { watched: serialized } })]

    const merged = await sync.pull(account)

    expect([...store.watchedKeysFor('tt9')].sort()).toEqual(['tt9|S1E3', 'tt9|S1E5'])
    expect(merged.library.find((item) => item.id === 'tt9')?.type).toBe('series')
    const showItem = merged.library.find((item) => item.id === 'tt9')!
    expect([...sync.watchedFromRemote(showItem)].sort()).toEqual(['tt9|S1E3', 'tt9|S1E5'])
    expect(sync.watchedFromRemote(movie('tt-unknown'))).toEqual(new Set())
  })

  it('keepsTempResumePointsOffTheShelfAndReopensTheirEpisode', async () => {
    const { client, store, sync, account } = setup()
    store.rememberEpisodes('tt6', [1, 2, 3].map((number) => episode('tt6', 1, number)))
    client.records = [
      record('tt5', {
        temp: true,
        state: {
          timeOffset: 120_000,
          duration: 600_000,
          video_id: 'tt5',
          lastWatched: '2026-01-02T00:00:00.000Z',
        },
      }),
      record('tt6', {
        type: 'series',
        temp: true,
        state: {
          timeOffset: 90_000,
          duration: 600_000,
          video_id: 'tt6:1:2',
          lastWatched: '2026-01-02T00:00:00.000Z',
        },
      }),
    ]

    const merged = await sync.pull(account)

    expect(merged.library).toEqual([])
    expect(store.library()).toEqual([])
    expect(store.entryFor('tt5', null)).toMatchObject({
      positionMs: 120_000,
      durationMs: 600_000,
      at: Date.parse('2026-01-02T00:00:00.000Z'),
    })
    const episodeEntry = store.entryFor('tt6', episode('tt6', 1, 2))
    expect(episodeEntry).toMatchObject({ positionMs: 90_000, durationMs: 600_000 })
    expect(episodeEntry?.episode).toMatchObject({ id: 'tt6:1:2', season: 1, episode: 2 })
    expect(store.watched()).toEqual(new Set())
  })
})

describe('StremioSync push', () => {
  it('preservesUnknownRecordAndStateFieldsWhenPatchingARecord', async () => {
    const { client, store, sync, account } = setup()
    client.records = [record('tt1', {
      customField: { nested: [1, 2] },
      state: {
        timeOffset: 1_000,
        duration: 5_000,
        video_id: 'tt1',
        flaggedWatched: 0,
        customState: 'keep',
      },
    })]
    await sync.pull(account)

    await sync.pushItem(account, movie('tt1'), { inLibrary: false })

    expect(client.pushes).toHaveLength(1)
    const pushed = client.pushes[0][0]
    expect(pushed.customField).toEqual({ nested: [1, 2] })
    expect(pushed.removed).toBe(true)
    expect(pushed._ctime).toBe('2026-01-01T00:00:00.000Z')
    expect(stateOf(pushed).customState).toBe('keep')
    expect(stateOf(pushed).timeOffset).toBe(1_000)
    expect(stateOf(pushed).duration).toBe(5_000)
    expect(stateOf(pushed).video_id).toBe('tt1')
    expect(sync.remoteRecord('tt1')).toEqual(pushed)
    expect(store.entryFor('tt1', null)).not.toBeNull()
  })

  it('retriesAFailedPushAllInsteadOfSkippingTheCachedChange', async () => {
    const { client, store, sync, account } = setup()
    store.changeLibraryMembership(movie('tt1'))

    client.failures = 1
    await expect(sync.pushAll(account)).rejects.toThrow('offline')
    expect(client.pushes).toHaveLength(0)
    expect(sync.remoteRecord('tt1')).toBeNull()

    await expect(sync.pushAll(account)).resolves.toBe(1)
    expect(client.pushes).toHaveLength(1)

    // The successful push is now cached, so nothing changed on the next pass.
    await expect(sync.pushAll(account)).resolves.toBe(0)
    expect(client.pushes).toHaveLength(1)
  })

  it('retriesAFailedSingleItemPush', async () => {
    const { client, sync, account } = setup()

    client.failures = 1
    await expect(sync.pushItem(account, movie('tt1'), { inLibrary: true })).rejects.toThrow('offline')
    expect(client.pushes).toHaveLength(0)

    await sync.pushItem(account, movie('tt1'), { inLibrary: true })
    expect(client.pushes).toHaveLength(1)
  })

  it('clearsAResumePointWithoutTouchingMembershipOrWatchedState', async () => {
    const { client, sync, account } = setup()
    client.records = [record('tt1', {
      state: {
        timeOffset: 1_000,
        duration: 5_000,
        video_id: 'tt1',
        flaggedWatched: 1,
      },
    })]
    await sync.pull(account)

    await sync.pushItem(account, movie('tt1'), { clearProgress: true })

    const pushed = client.pushes[0][0]
    expect(pushed.removed).toBe(false)
    expect(pushed.temp).toBe(false)
    expect(stateOf(pushed).timeOffset).toBe(0)
    expect(stateOf(pushed).video_id).toBeNull()
    expect(stateOf(pushed).duration).toBe(5_000)
    expect(stateOf(pushed).flaggedWatched).toBe(1)
  })

  it('buildsASeriesWatchedBitfieldFromTheRememberedEpisodeList', async () => {
    const { client, store, sync, account } = setup()
    const series = show('tt7', 'Show')
    store.changeLibraryMembership(series)
    store.rememberEpisodes('tt7', [1, 2, 3].map((number) => episode('tt7', 1, number)))
    store.markWatched('tt7|S1E2')

    await sync.pushItem(account, series, { inLibrary: true })

    const pushed = client.pushes[0][0]
    expect(pushed.type).toBe('series')
    expect(pushed.removed).toBe(false)
    expect(pushed.temp).toBe(false)
    expect(stateOf(pushed).flaggedWatched).toBe(0)
    expect(WatchedBitfield.decode(
      stateOf(pushed).watched as string,
      ['tt7:1:1', 'tt7:1:2', 'tt7:1:3'],
    )).toEqual(new Set(['tt7:1:2']))
    expect(mediaIdForWatchedKey('tt7|S1E2')).toBe('tt7')
    expect(continueKey({
      item: series,
      episode: episode('tt7', 1, 2),
      positionMs: 1,
      durationMs: 2,
      at: 0,
    })).toBe(progressKey('tt7', episode('tt7', 1, 2)))
  })

  it('forgetsRemoteStateSoTheNextSignInDoesNotResurrectIt', async () => {
    const { client, sync, account } = setup()
    client.records = [record('tt1', { state: { watched: null } })]
    const merged = await sync.pull(account)
    expect(sync.remoteRecord('tt1')).not.toBeNull()
    expect(sync.watchedFromRemote(merged.library[0])).toEqual(new Set())

    await sync.forget()

    expect(sync.remoteRecord('tt1')).toBeNull()
    expect(sync.watchedFromRemote(merged.library[0])).toEqual(new Set())
  })
})
