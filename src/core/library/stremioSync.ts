import { isObject } from '../stremio/json'
import type { LibraryStore } from './libraryStore'
import {
  continueKey,
  episodeForVideoId,
  libraryItemInShelf,
  mediaIdForWatchedKey,
  mediaItemForRecord,
  parseInstantMillis,
  progressKey,
  readLibraryRecord,
  readLibraryState,
  watchedKeyForVideoId,
  WatchedBitfield,
} from './stremioLibrary'
import type { ContinueItem, MediaItem, StremioLibraryItem } from './stremioLibrary'

/** A raw `libraryItem` record. Unknown fields arrive and leave untouched. */
export type StremioLibraryRecord = Record<string, unknown>

/**
 * The structural Stremio account contract the sync engine needs. The account type itself is
 * owned by `src/core/stremio/account.ts`; this interface only says a client can list the raw
 * `libraryItem` collection for an account and push records back to it.
 */
export interface StremioLibrarySyncClient<Account> {
  libraryItems(account: Account, signal?: AbortSignal): Promise<readonly StremioLibraryRecord[]>
  pushLibraryItems(
    account: Account,
    records: readonly StremioLibraryRecord[],
    signal?: AbortSignal,
  ): Promise<void>
}

export type PullOptions = {
  /**
   * First sync after signing in, or after switching back to the account. Local marks and resume
   * points the account does not have yet survive and are uploaded instead of erased.
   */
  keepLocal?: boolean
  signal?: AbortSignal
  shouldApply?: () => boolean
}

export class LibraryPullSuperseded extends Error {}

export type PushItemOptions = {
  /** null leaves membership alone; true/false adds/removes the title. */
  inLibrary?: boolean | null
  /** null leaves the resume point alone. */
  progress?: ContinueItem | null
  /** Explicitly removes `timeOffset` / `video_id` without touching watched state. */
  clearProgress?: boolean
  /** Writes a tombstone (`removed: true`) for this title. */
  removed?: boolean
  signal?: AbortSignal
}

export type PushAllOptions = {
  /** Metadata lookup for a watched title that is not on the shelf; defaults to the store. */
  known?: (id: string) => MediaItem | null
  signal?: AbortSignal
}

export type StremioMergeResult = {
  library: MediaItem[]
  watched: Set<string>
  progress: ContinueItem[]
  titles: number
  watchedTitles: number
}

type BuiltRecord = {
  record: StremioLibraryItem
  raw: StremioLibraryRecord
}

export interface StremioSyncOptions {
  now?: () => number
}

function nonBlank(value: string | null | undefined): string | null {
  return value !== undefined && value !== null && value.trim() !== '' ? value : null
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => sameValue(value, right[index]))
  }
  if (isObject(left) && isObject(right)) {
    const leftKeys = Object.keys(left)
    const rightKeys = Object.keys(right)
    if (leftKeys.length !== rightKeys.length) return false
    return leftKeys.every((key) =>
      Object.prototype.hasOwnProperty.call(right, key) && sameValue(left[key], right[key]))
  }
  return false
}

function sameRecord(candidate: StremioLibraryItem, current: StremioLibraryItem | undefined): boolean {
  if (current === undefined) return false
  // Timestamps change on every build by design; everything else must match to skip a push.
  return sameValue(
    { ...candidate, mtime: '', ctime: null },
    { ...current, mtime: '', ctime: null },
  )
}

function watchedForId(watched: ReadonlySet<string>, id: string): Set<string> {
  return new Set([...watched].filter((key) => key.startsWith(`${id}|`)))
}

function episodeIdForWatchedKey(mediaId: string, key: string): string | null {
  const prefix = `${mediaId}|`
  if (!key.startsWith(prefix)) return null
  const suffix = key.slice(prefix.length)
  if (!suffix.startsWith('S')) return null
  const rest = suffix.slice(1)
  const separator = rest.indexOf('E')
  if (separator < 0) return null
  const season = rest.slice(0, separator)
  const episode = rest.slice(separator + 1)
  if (!/^[+-]?\d+$/.test(season) || !/^[+-]?\d+$/.test(episode)) return null
  return `${mediaId}:${Number(season)}:${Number(episode)}`
}

function removeWatchedFor(watched: Set<string>, mediaId: string): void {
  for (const key of [...watched]) {
    if (key.startsWith(`${mediaId}|`)) watched.delete(key)
  }
}

/**
 * Bridges Tandem's on-device shelf to the Stremio `libraryItem` collection.
 *
 * A record carries three things at once: shelf membership (`removed`), watched state
 * (`flaggedWatched` for a film, the watched bitfield for episodes) and the resume point
 * (`timeOffset` / `duration` / `video_id`). Pull merges them in one pass so a title cannot end up
 * on the shelf with its resume point missing.
 *
 * Two merge modes: [pull] with `keepLocal: false` is the routine pull, where the account wins
 * (an unwatch or a tombstone from another device lands here). `keepLocal: true` is the first
 * sync after signing in or switching back to the account, where anything this phone recorded
 * while signed out must survive and be uploaded, not be erased by the account.
 *
 * Pushes patch the last raw record seen for an id, so fields this port never reads (custom
 * metadata, unknown state keys) survive a round trip. A failed push leaves that cache untouched,
 * which makes the next `pushAll` retry the same change instead of skipping it.
 */
export class StremioSync<Account> {
  private readonly remoteRecords = new Map<string, StremioLibraryItem>()
  private readonly remoteRaw = new Map<string, StremioLibraryRecord>()
  private readonly now: () => number
  private tail: Promise<void> = Promise.resolve()

  constructor(
    private readonly client: StremioLibrarySyncClient<Account>,
    private readonly store: LibraryStore,
    options: StremioSyncOptions = {},
  ) {
    this.now = options.now ?? Date.now
  }

  /**
   * Pulls the account library and applies it to the local shelf. The account is the authority on
   * routine pulls; `keepLocal` keeps marks and resume points this device made that the account
   * does not have yet.
   */
  async pull(account: Account, options: PullOptions = {}): Promise<StremioMergeResult> {
    const keepLocal = options.keepLocal ?? false
    return this.runExclusive(async () => {
      options.signal?.throwIfAborted()
      const rawRecords = await this.client.libraryItems(account, options.signal)
      options.signal?.throwIfAborted()
      if (options.shouldApply?.() === false) throw new LibraryPullSuperseded()
      const records: StremioLibraryItem[] = []
      for (const raw of rawRecords) {
        const record = readLibraryRecord(raw)
        if (record === null) continue
        records.push(record)
        this.remoteRecords.set(record.id, record)
        this.remoteRaw.set(record.id, raw)
      }

      const localLibrary = this.store.library()
      const localWatched = this.store.watched()
      const localProgress = this.store.progress()
      const episodeIds = this.store.allEpisodeIds()
      const localIds = new Set(localLibrary.map((item) => item.id))

      const library = new Map<string, MediaItem>()
      // Titles the account added since the last pull land newest-first; a title already here
      // keeps the place it had, so the grid does not reshuffle on every sync.
      records
        .filter((record) => libraryItemInShelf(record) && !localIds.has(record.id))
        .sort((left, right) => addedAtMillis(right) - addedAtMillis(left))
        .forEach((record) => library.set(record.id, mediaItemForRecord(record)))
      for (const item of localLibrary) library.set(item.id, item)

      const touched = new Set<string>()
      const watched = new Set<string>()
      if (keepLocal) {
        for (const key of localWatched) watched.add(key)
      }

      for (const record of records) {
        const mediaId = record.id
        touched.add(mediaId)
        const state = record.state
        if (record.removed && !record.temp) {
          library.delete(mediaId)
          removeWatchedFor(watched, mediaId)
          continue
        }

        if (libraryItemInShelf(record)) {
          const existing = library.get(mediaId)
          const base = existing ?? mediaItemForRecord(record)
          library.set(mediaId, {
            ...base,
            name: nonBlank(record.name) ?? existing?.name ?? mediaId,
            type: record.type === 'series' ? 'series' : (existing?.type ?? 'movie'),
            poster: record.poster ?? existing?.poster ?? null,
          })
        }

        const titleKey = progressKey(mediaId, null)
        if (record.type === 'series') {
          const ids = episodeIds[mediaId] ?? []
          if (ids.length > 0 && (!keepLocal || state.watched !== null)) {
            const decoded = state.watched === null
              ? []
              : [...WatchedBitfield.decode(state.watched, ids)]
                .map((videoId) => watchedKeyForVideoId(mediaId, videoId))
            // A first-sign-in pull unions: an episode marked here while signed out must survive
            // long enough for pushAll to upload it. Routine pulls let the account's bitfield win,
            // so an unwatch on another device propagates.
            if (!keepLocal) {
              for (const key of [...watched]) {
                if (key !== titleKey && key.startsWith(`${mediaId}|`)) watched.delete(key)
              }
            }
            for (const key of decoded) watched.add(key)
          }
        }
        if (state.flaggedWatched > 0) {
          watched.add(titleKey)
        } else if (!keepLocal) {
          watched.delete(titleKey)
        }
      }

      // Marks for a title the account has no record of were made on this device and are pending
      // upload, so they stay. Routine pulls do not resurrect marks the account dropped.
      if (!keepLocal) {
        for (const key of localWatched) {
          if (!touched.has(mediaIdForWatchedKey(key))) watched.add(key)
        }
      }

      const progress = new Map<string, ContinueItem>()
      for (const record of records) {
        if (record.removed && !record.temp) continue
        const state = record.state
        if (state.timeOffset <= 0 || state.duration <= 0) continue
        const key = watchedKeyForVideoId(record.id, state.videoId)
        const existing = localProgress.find((entry) => continueKey(entry) === key)
        const remoteAt = Math.max(
          parseInstantMillis(state.lastWatched) ?? 0,
          parseInstantMillis(record.mtime) ?? 0,
        )
        if (keepLocal && existing !== undefined && existing.at >= remoteAt) {
          progress.set(key, existing)
          continue
        }
        const item = library.get(record.id) ?? existing?.item ?? mediaItemForRecord(record)
        progress.set(key, {
          item,
          episode: episodeForVideoId(record.id, state.videoId) ?? existing?.episode ?? null,
          positionMs: state.timeOffset,
          durationMs: state.duration,
          at: remoteAt > 0 ? remoteAt : this.now(),
        })
      }
      // A resume point is one per title in Stremio. Routine pulls drop local points the account
      // no longer has; first-sign-in pulls keep them so they can be uploaded.
      for (const entry of localProgress) {
        const id = entry.item.id
        const record = records.find((candidate) => candidate.id === id)
        const accountPoint = record !== undefined && record.state.timeOffset > 0 &&
          watchedKeyForVideoId(id, record.state.videoId) === continueKey(entry)
        if (keepLocal || !touched.has(id) || accountPoint) {
          if (!progress.has(continueKey(entry))) progress.set(continueKey(entry), entry)
        }
      }

      const merged: StremioMergeResult = {
        library: [...library.values()],
        watched,
        progress: [...progress.values()],
        titles: library.size,
        watchedTitles: new Set([...watched].map(mediaIdForWatchedKey)).size,
      }
      this.store.replaceAll(merged.library, merged.watched, merged.progress)
      return merged
    })
  }

  /**
   * Writes one title back. `inLibrary` null means "leave membership alone", `progress` null
   * means "leave the resume point alone"; `clearProgress` explicitly removes it.
   */
  async pushItem(account: Account, item: MediaItem, options: PushItemOptions = {}): Promise<void> {
    return this.runExclusive(async () => {
      if (item.id.trim() === '') return
      options.signal?.throwIfAborted()
      const watched = this.store.watchedKeysFor(item.id)
      const episodes = this.store.episodeIdsFor(item.id)
      const built = this.build(
        item,
        options.inLibrary ?? null,
        options.progress ?? null,
        options.clearProgress ?? false,
        options.removed ?? false,
        watched,
        episodes,
      )
      await this.client.pushLibraryItems(account, [built.raw], options.signal)
      this.rememberBuilt(built)
    })
  }

  /**
   * Pushes everything the local shelf knows that the account does not: the first sign-in with
   * marks made while signed out, and any state created while the network was away.
   */
  async pushAll(account: Account, options: PushAllOptions = {}): Promise<number> {
    const known = options.known ?? ((id: string) => this.store.knownItem(id))
    return this.runExclusive(async () => {
      options.signal?.throwIfAborted()
      const library = this.store.library()
      const watched = this.store.watched()
      const progress = this.store.progress()
      const episodes = this.store.allEpisodeIds()

      const built = new Map<string, BuiltRecord>()
      for (const item of library) {
        const entry = progress.find((candidate) => candidate.item.id === item.id) ?? null
        built.set(item.id, this.build(
          item, true, entry, false, false, watchedForId(watched, item.id), episodes[item.id] ?? [],
        ))
      }
      for (const entry of progress) {
        if (built.has(entry.item.id)) continue
        built.set(entry.item.id, this.build(
          entry.item, null, entry, false, false, watchedForId(watched, entry.item.id),
          episodes[entry.item.id] ?? [],
        ))
      }
      for (const id of new Set([...watched].map(mediaIdForWatchedKey))) {
        if (built.has(id)) continue
        const item = known(id)
        if (item === null) continue
        built.set(id, this.build(
          item, null, null, false, false, watchedForId(watched, id), episodes[id] ?? [],
        ))
      }

      const changed = [...built.values()]
        .filter((candidate) => !sameRecord(candidate.record, this.remoteRecords.get(candidate.record.id)))
      if (changed.length > 0) {
        await this.client.pushLibraryItems(account, changed.map((candidate) => candidate.raw), options.signal)
      }
      for (const candidate of changed) this.rememberBuilt(candidate)
      return changed.length
    })
  }

  /**
   * Episodes the account already marks watched for `item`, decoded against its own video list.
   * Stremio stores watched episodes as a bitfield; the list is the only way to align it.
   */
  watchedFromRemote(item: MediaItem): Set<string> {
    const record = this.remoteRecords.get(item.id)
    if (record === undefined) return new Set()
    const serialized = record.state.watched
    if (serialized === null) return new Set()
    const ids = item.videos.length >= 2
      ? item.videos.map((episode) => episode.id)
      : this.store.episodeIdsFor(item.id)
    if (ids.length === 0) return new Set()
    return new Set([...WatchedBitfield.decode(serialized, ids)]
      .map((videoId) => watchedKeyForVideoId(item.id, videoId)))
  }

  /** The next sign-in must not resurrect this account's records. */
  async forget(): Promise<void> {
    return this.runExclusive(() => {
      this.remoteRecords.clear()
      this.remoteRaw.clear()
      return Promise.resolve()
    })
  }

  /** The last raw record pulled or successfully pushed for an id, for callers that inspect it. */
  remoteRecord(id: string): StremioLibraryRecord | null {
    return this.remoteRaw.get(id) ?? null
  }

  private build(
    item: MediaItem,
    inLibrary: boolean | null,
    progress: ContinueItem | null,
    clearProgress: boolean,
    removed: boolean,
    watchedKeys: ReadonlySet<string>,
    episodeIds: readonly string[],
  ): BuiltRecord {
    const baseRaw = this.remoteRaw.get(item.id)
    const base = this.remoteRecords.get(item.id) ??
      (baseRaw === undefined ? null : readLibraryRecord(baseRaw))
    const stateRaw: StremioLibraryRecord =
      baseRaw !== undefined && isObject(baseRaw.state) ? { ...baseRaw.state } : {}
    const baseState = readLibraryState(stateRaw)
    const nowMs = this.now()
    const nowIso = new Date(nowMs).toISOString()

    if (progress !== null) {
      stateRaw.timeOffset = Math.max(0, progress.positionMs)
      stateRaw.duration = Math.max(0, progress.durationMs)
      stateRaw.video_id = progress.episode?.id ?? null
      stateRaw.timeWatched = Math.max(baseState.timeWatched, Math.max(0, progress.positionMs))
      stateRaw.lastWatched = new Date(progress.at > 0 ? progress.at : nowMs).toISOString()
    }
    if (clearProgress) {
      stateRaw.timeOffset = 0
      stateRaw.video_id = null
    }
    if (watchedKeys.has(`${item.id}|movie`)) {
      stateRaw.flaggedWatched = Math.max(1, baseState.flaggedWatched)
      stateRaw.timesWatched = Math.max(1, baseState.timesWatched)
    } else {
      stateRaw.flaggedWatched = 0
    }
    if (item.type === 'series') {
      // The bitfield is aligned to the full episode list. A library copy carries one episode,
      // so the remembered id list is what makes the bits mean anything.
      const videos = item.videos.length >= 2 ? item.videos.map((episode) => episode.id) : episodeIds
      if (videos.length > 0) {
        const ids = new Set<string>()
        for (const key of watchedKeys) {
          const videoId = episodeIdForWatchedKey(item.id, key)
          if (videoId !== null) ids.add(videoId)
        }
        const encoded = WatchedBitfield.encode(videos, ids)
        if (encoded !== null) stateRaw.watched = encoded
      }
    }

    const isRemoved = removed || inLibrary === false
    const onShelf = isRemoved
      ? false
      : inLibrary === true
        ? true
        : (base !== null && libraryItemInShelf(base))
    const temp = isRemoved
      ? false
      : inLibrary === true
        ? false
        : inLibrary === false
          ? false
          : (base?.temp ?? !onShelf)

    const raw: StremioLibraryRecord = { ...(baseRaw ?? {}) }
    raw._id = item.id
    raw.name = nonBlank(item.name) ?? base?.name ?? item.id
    raw.type = item.type === 'series' ? 'series' : 'movie'
    raw.poster = item.poster ?? base?.poster ?? null
    raw.posterShape = base?.posterShape ?? 'poster'
    raw.removed = isRemoved
    raw.temp = temp
    raw._ctime = base?.ctime ?? nowIso
    raw._mtime = nowIso
    raw.state = stateRaw
    const record = readLibraryRecord(raw)
    if (record === null) throw new Error(`Library record for ${item.id} could not be read back`)
    return { record, raw }
  }

  private rememberBuilt(built: BuiltRecord): void {
    this.remoteRecords.set(built.record.id, built.record)
    this.remoteRaw.set(built.record.id, built.raw)
  }

  /** Serializes the async parts without blocking the synchronous store reads in between. */
  private runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task, task)
    this.tail = result.then(() => undefined, () => undefined)
    return result
  }
}

function addedAtMillis(record: StremioLibraryItem): number {
  return parseInstantMillis(record.ctime) ?? parseInstantMillis(record.mtime) ?? 0
}
