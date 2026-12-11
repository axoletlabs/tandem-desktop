import type { Episode } from '../models/stremio'
import { isObject } from '../stremio/json'
import {
  continueKey,
  continueFraction,
  continueWatchingSnapshot,
  progressKey,
  readContinueItem,
  readMediaItem,
} from './stremioLibrary'
import type { ContinueItem, ContinueWatchingSnapshot, MediaItem } from './stremioLibrary'

/**
 * The synchronous key/value store the library is persisted through. On the desktop this is a
 * `localStorage`-backed adapter, matching the Android build's SharedPreferences contract; tests
 * inject an in-memory map. Reads and writes are synchronous because the library is small.
 */
export interface LibraryPersistence {
  read(key: string): string | null
  write(key: string, value: string): void
}

export interface LibraryStoreOptions {
  now?: () => number
}

/** The single key the whole library lives under: one read and one write per change. */
export const librarySnapshotKey = 'library'

/**
 * Caps mirror the Android store. A Stremio shelf can hold thousands of titles, and cutting it at
 * a small number made a real account look shorter than it is.
 */
export const libraryLimits = {
  library: 1_000,
  watched: 6_000,
  continueItems: 60,
  rail: 12,
  known: 600,
  sourceMemory: 200,
  episodeSeries: 60,
  /** Below this a "resume" would just replay the opening titles. */
  minResumeMs: 15_000,
  /** Within this of the end the title counts as finished, not as a resume point. */
  finishGraceMs: 20_000,
} as const

/** The immutable, identity-stable state returned by [LibraryStore.getSnapshot]. */
export interface LibrarySnapshot {
  readonly library: readonly MediaItem[]
  readonly watched: ReadonlySet<string>
  readonly progress: readonly ContinueItem[]
  readonly dismissed: ReadonlySet<string>
  readonly continueWatching: ContinueWatchingSnapshot
  readonly known: readonly MediaItem[]
  readonly episodes: Readonly<Record<string, readonly string[]>>
}

type StoreState = {
  library: MediaItem[]
  watched: string[]
  progress: ContinueItem[]
  dismissed: string[]
  known: MediaItem[]
  sources: [string, string][]
  episodes: [string, string[]][]
}

const emptyState = (): StoreState => ({
  library: [],
  watched: [],
  progress: [],
  dismissed: [],
  known: [],
  sources: [],
  episodes: [],
})

function readStringList(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim() === '' || seen.has(entry)) continue
    seen.add(entry)
    out.push(entry)
    if (out.length >= limit) break
  }
  return out
}

function readMediaItems(value: unknown, limit: number): MediaItem[] {
  if (!Array.isArray(value)) return []
  const out: MediaItem[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    const item = readMediaItem(entry)
    if (item === null || seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
    if (out.length >= limit) break
  }
  return out
}

function readContinueItems(value: unknown, limit: number): ContinueItem[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: ContinueItem[] = []
  for (const entry of value) {
    const item = readContinueItem(entry)
    if (item === null || seen.has(continueKey(item))) continue
    seen.add(continueKey(item))
    out.push(item)
  }
  return out.sort((left, right) => right.at - left.at).slice(0, limit)
}

function readSources(value: unknown): [string, string][] {
  if (!isObject(value)) return []
  const entries: [string, string][] = []
  for (const [key, source] of Object.entries(value)) {
    if (key.trim() === '' || typeof source !== 'string' || source.trim() === '') continue
    entries.push([key, source])
  }
  return entries.slice(-libraryLimits.sourceMemory)
}

function readEpisodes(value: unknown): [string, string[]][] {
  if (!isObject(value)) return []
  const entries: [string, string[]][] = []
  for (const [id, ids] of Object.entries(value)) {
    if (id.trim() === '' || !Array.isArray(ids)) continue
    const list = ids.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
    if (list.length === 0) continue
    entries.push([id, list])
  }
  return entries.slice(-libraryLimits.episodeSeries)
}

function shelfCopy(item: MediaItem): MediaItem {
  return { ...item, videos: item.videos.slice(0, 1) }
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/**
 * Local library, watched marks and resume points, persisted as one JSON snapshot.
 *
 * The shelf is the on-device source of truth: a signed-in account mirrors it through
 * [StremioSync], and a phone-only library simply never syncs. Every mutation rebuilds one
 * immutable snapshot, writes it through the injected synchronous persistence once, and only
 * then notifies subscribers, so `useSyncExternalStore(store.subscribe, store.getSnapshot)`
 * never observes a half-applied state.
 */
export class LibraryStore {
  private state: StoreState
  private snapshot: LibrarySnapshot
  private readonly listeners = new Set<() => void>()
  private readonly now: () => number

  constructor(
    private readonly persistence: LibraryPersistence,
    options: LibraryStoreOptions = {},
  ) {
    this.now = options.now ?? Date.now
    this.state = this.load()
    this.snapshot = this.buildSnapshot(this.state)
  }

  readonly getSnapshot = (): LibrarySnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  library(): readonly MediaItem[] {
    return this.state.library
  }

  isInLibrary(id: string): boolean {
    return this.state.library.some((item) => item.id === id)
  }

  /** Changes shelf membership independently of watched marks and resume points. */
  changeLibraryMembership(item: MediaItem, inLibrary: boolean | null = null): readonly MediaItem[] {
    const saved = this.isInLibrary(item.id)
    const shouldSave = inLibrary ?? !saved
    if (saved === shouldSave) return this.state.library
    const next = shouldSave
      ? [shelfCopy(item), ...this.state.library].slice(0, libraryLimits.library)
      : this.state.library.filter((entry) => entry.id !== item.id)
    this.commit({ ...this.state, library: next })
    return this.state.library
  }

  /**
   * The full ordered episode id list for a series the user has opened. Stremio stores watched
   * episodes as a bitfield whose bits line up with this list, so a push built from a one-episode
   * library copy would be meaningless. Persisting ids (not episodes) keeps the cost tiny.
   */
  rememberEpisodes(id: string, videos: readonly Episode[]): void {
    const ids = videos.map((video) => video.id).filter((videoId) => videoId.trim() !== '')
    if (id.trim() === '' || ids.length < 2) return
    const current = this.episodeIdsFor(id)
    if (sameIds(current, ids)) return
    const entries = this.state.episodes.map((entry): [string, string[]] => [entry[0], entry[1]])
    const index = entries.findIndex(([seriesId]) => seriesId === id)
    if (index < 0) entries.push([id, ids])
    else entries[index] = [id, ids]
    this.commit({ ...this.state, episodes: entries.slice(-libraryLimits.episodeSeries) })
  }

  episodeIdsFor(id: string): string[] {
    const entry = this.state.episodes.find(([seriesId]) => seriesId === id)
    return entry === undefined ? [] : [...entry[1]]
  }

  /** Every remembered episode list, read once when a full sync needs them all. */
  allEpisodeIds(): Record<string, string[]> {
    return Object.fromEntries(this.state.episodes.map(([id, ids]) => [id, [...ids]]))
  }

  watched(): Set<string> {
    return new Set(this.state.watched)
  }

  /** All watched keys for one title, e.g. every episode of a series. */
  watchedKeysFor(id: string): Set<string> {
    return new Set(this.state.watched.filter((key) => key.startsWith(`${id}|`)))
  }

  /**
   * Replaces the whole local mirror after a Stremio account pull. The library, watched set and
   * resume points always travel together: a half-applied sync would leave a show marked
   * watched with no way to reach it.
   */
  replaceAll(
    library: readonly MediaItem[],
    watched: ReadonlySet<string>,
    progress: readonly ContinueItem[],
  ): void {
    const seen = new Set<string>()
    const nextLibrary: MediaItem[] = []
    for (const item of library) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      nextLibrary.push(item)
      if (nextLibrary.length >= libraryLimits.library) break
    }
    const nextWatched = [...watched].slice(0, libraryLimits.watched)
    const nextProgress = [...progress]
      .sort((left, right) => right.at - left.at)
      .slice(0, libraryLimits.continueItems)
    this.commit({
      ...this.state,
      library: nextLibrary,
      watched: nextWatched,
      progress: nextProgress,
    })
  }

  /**
   * Minimal metadata for anything ever opened, so a watched mark or resume point created
   * before signing in can still be pushed as a real Stremio record (which needs a name).
   */
  remember(item: MediaItem): void {
    if (item.id.trim() === '') return
    const next = [
      shelfCopy(item),
      ...this.state.known.filter((entry) => entry.id !== item.id),
    ].slice(0, libraryLimits.known)
    this.commit({ ...this.state, known: next })
  }

  known(): readonly MediaItem[] {
    return this.state.known
  }

  knownItem(id: string): MediaItem | null {
    return this.state.known.find((item) => item.id === id) ?? null
  }

  toggleWatched(key: string): Set<string> {
    const current = new Set(this.state.watched)
    if (!current.delete(key)) current.add(key)
    const next = [...current].slice(0, libraryLimits.watched)
    this.commit({ ...this.state, watched: next })
    return new Set(next)
  }

  markWatched(key: string): Set<string> {
    if (this.state.watched.includes(key)) return this.watched()
    const next = [...this.state.watched, key].slice(0, libraryLimits.watched)
    this.commit({ ...this.state, watched: next })
    return new Set(next)
  }

  /** Adds marks discovered on the Stremio account without unmarking anything local. */
  addWatched(keys: Iterable<string>): Set<string> {
    const current = new Set(this.state.watched)
    const before = current.size
    for (const key of keys) current.add(key)
    if (current.size === before) return this.watched()
    const next = [...current].slice(0, libraryLimits.watched)
    this.commit({ ...this.state, watched: next })
    return new Set(next)
  }

  progress(): readonly ContinueItem[] {
    return this.state.progress
  }

  entryFor(mediaId: string, episode: Episode | null): ContinueItem | null {
    const key = progressKey(mediaId, episode)
    return this.state.progress.find((entry) => continueKey(entry) === key) ?? null
  }

  /** The source that last started successfully for this title/episode, if any. */
  lastSource(key: string): string | null {
    return this.state.sources.find(([entryKey]) => entryKey === key)?.[1] ?? null
  }

  rememberSource(key: string, sourceKey: string | null): void {
    if (key.trim() === '' || sourceKey === null || sourceKey.trim() === '') return
    if (this.lastSource(key) === sourceKey) return
    const entries = this.state.sources.map((entry): [string, string] => [entry[0], entry[1]])
    const index = entries.findIndex(([entryKey]) => entryKey === key)
    if (index < 0) entries.push([key, sourceKey])
    else entries[index] = [key, sourceKey]
    this.commit({ ...this.state, sources: entries.slice(-libraryLimits.sourceMemory) })
  }

  saveProgress(
    item: MediaItem,
    episode: Episode | null,
    positionMs: number,
    durationMs: number,
  ): readonly ContinueItem[] {
    const key = progressKey(item.id, episode)
    const rest = this.state.progress.filter((entry) => continueKey(entry) !== key)
    const finished = durationMs > 0 && positionMs >= durationMs - libraryLimits.finishGraceMs
    const keep = !finished && positionMs >= libraryLimits.minResumeMs
    const next = keep
      ? [
        {
          item: shelfCopy(item),
          episode,
          positionMs,
          durationMs,
          at: this.now(),
        },
        ...rest,
      ].slice(0, libraryLimits.continueItems)
      : rest
    let dismissed = this.state.dismissed
    if (keep && dismissed.includes(key)) dismissed = dismissed.filter((entry) => entry !== key)
    this.commit({ ...this.state, progress: next, dismissed })
    return this.state.progress
  }

  finishProgress(key: string): void {
    const progress = this.state.progress
    const separator = key.lastIndexOf('|')
    const title = separator < 0 ? key : key.slice(0, separator)
    const next = progress.filter((entry) => continueKey(entry) !== key)
    let newest: ContinueItem | null = null
    for (const entry of progress) {
      if (entry.item.id !== title || continueFraction(entry) >= 0.95) continue
      if (newest === null || entry.at > newest.at) newest = entry
    }
    let dismissed = this.state.dismissed
    if (newest !== null && continueKey(newest) === key) {
      // Keep individual episode offsets, but finishing the latest episode ends this card.
      const olderKeys = new Set(next
        .filter((entry) => entry.item.id === title)
        .map((entry) => continueKey(entry)))
      dismissed = [...new Set([...dismissed, ...olderKeys])]
    }
    this.commit({ ...this.state, progress: next, dismissed })
  }

  /** Hides this card on this device while keeping its resume point and account state. */
  dismissContinueWatching(key: string): void {
    if (this.state.dismissed.includes(key)) return
    this.commit({ ...this.state, dismissed: [...this.state.dismissed, key] })
  }

  continueWatching(): ContinueWatchingSnapshot {
    return this.snapshot.continueWatching
  }

  private load(): StoreState {
    let raw: string | null
    try {
      raw = this.persistence.read(librarySnapshotKey)
    } catch {
      return emptyState()
    }
    if (raw === null) return emptyState()
    let parsed: unknown
    try {
      parsed = JSON.parse(raw) as unknown
    } catch {
      return emptyState()
    }
    if (!isObject(parsed)) return emptyState()
    const snapshot = parsed
    return {
      library: readMediaItems(snapshot.library, libraryLimits.library),
      watched: readStringList(snapshot.watched, libraryLimits.watched),
      progress: readContinueItems(snapshot.progress, libraryLimits.continueItems),
      dismissed: readStringList(snapshot.dismissed, Number.MAX_SAFE_INTEGER),
      known: readMediaItems(snapshot.known, libraryLimits.known),
      sources: readSources(snapshot.sources),
      episodes: readEpisodes(snapshot.episodes),
    }
  }

  private buildSnapshot(state: StoreState): LibrarySnapshot {
    return {
      library: state.library,
      watched: new Set(state.watched),
      progress: state.progress,
      dismissed: new Set(state.dismissed),
      continueWatching: continueWatchingSnapshot(
        state.progress,
        new Set(state.dismissed),
        libraryLimits.rail,
      ),
      known: state.known,
      episodes: Object.fromEntries(state.episodes.map(([id, ids]) => [id, ids])),
    }
  }

  private commit(next: StoreState): void {
    this.state = next
    this.snapshot = this.buildSnapshot(next)
    try {
      this.persistence.write(librarySnapshotKey, JSON.stringify({
        version: 1,
        library: next.library,
        watched: next.watched,
        progress: next.progress,
        dismissed: next.dismissed,
        known: next.known,
        sources: Object.fromEntries(next.sources),
        episodes: Object.fromEntries(next.episodes),
      }))
    } catch {
      // Persistence is optional; the in-memory shelf stays authoritative for this session.
    }
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        // A broken subscriber must not stop the store or the other subscribers.
      }
    }
  }
}
