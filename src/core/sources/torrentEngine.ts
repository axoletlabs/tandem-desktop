import type { TorrentFileEntry } from './fileSelection'
import { pickFile } from './fileSelection'
import { buildMagnet } from './magnetBuilder'
import { trackersWithDefaults } from './trackers'

/**
 * What the app asks a torrent source for. `infoHash` and `trackers` come from the Stremio
 * stream; `fileIdx` and `filename` are the addon's hints, never trusted as the final file.
 * `episode` is carried for a series source so a caller can build a filename hint; the filename
 * itself is what file selection reads.
 */
export interface TorrentRequest {
  infoHash: string
  fileIdx?: number
  filename?: string
  trackers?: string[]
  episode?: { season: number; episode: number }
}

export interface TorrentHandle {
  id: string
  /** Loopback URL with a byte-range endpoint. Machine-local: never relay it to a room. */
  url: string
  fileIdx: number
}

export type TorrentPhase = 'metadata' | 'ready' | 'paused' | 'error'

/** Progress is 0..1 of the torrent; speed is bytes per second; peers is live peer count. */
export interface TorrentStatus {
  phase: TorrentPhase
  progress: number
  verifiedPrefixBytes?: number
  verifiedBytes?: number
  downloadBytesPerSecond: number
  peers: number
  message?: string
}

export interface TorrentEngine {
  preload?(requests: TorrentRequest[]): () => void
  start(request: TorrentRequest, signal?: AbortSignal): Promise<TorrentHandle>
  status(id: string): Promise<TorrentStatus>
  stop(id: string): Promise<void>
}

/** What a native session reports after metadata resolves. */
export interface TorrentSession {
  id: string
  baseUrl: string
  infoHash: string
  name?: string
  files: TorrentFileEntry[]
}

/**
 * The two native steps behind one start. `open` resolves metadata and leaves the torrent paused
 * so nothing downloads before a file is chosen; `activate` selects that file and starts it.
 */
export interface TorrentBackend {
  open(magnet: string, candidate?: number): Promise<TorrentSession>
  activate(magnet: string, id: string, fileIdx: number, candidate?: number): Promise<TorrentSession>
  status(id: string): Promise<TorrentStatus>
  close(id: string): Promise<void>
}

export function magnetFor(request: TorrentRequest): string {
  return buildMagnet(request.infoHash, trackersWithDefaults(request.trackers ?? []))
}

export function createTorrentEngine(backend: TorrentBackend): TorrentEngine {
  let generation = 0
  let current: TorrentHandle | undefined

  // Every candidate gets a separate native lease. Only an explicit start can
  // promote it, and only for the exact same magnet and file hints.
  const warm = new Map<string, { abort: AbortController; handle: Promise<TorrentHandle> }>()
  const keyFor = (request: TorrentRequest) => JSON.stringify([magnetFor(request), request.fileIdx, request.filename])

  function discard(key: string) {
    const entry = warm.get(key)
    if (!entry) return
    warm.delete(key)
    entry.abort.abort()
    void entry.handle.then(({ id }) => quietly(backend.close(id)), () => undefined)
  }

  async function prepare(request: TorrentRequest, signal?: AbortSignal, candidate?: number) {
    const magnet = magnetFor(request)
    const ticket = generation
    const opening = backend.open(magnet, candidate)

    let session: TorrentSession
    try {
      session = await abortable(opening, signal)
    } catch (error) {
      // The native call cannot be cancelled; close the session if metadata still resolves.
      if (signal?.aborted) {
        void opening.then((late) => backend.close(late.id).catch(() => undefined), () => undefined)
      }
      throw error
    }

    const id = session.id
    if (signal?.aborted) {
      await quietly(backend.close(id))
      throw abortReason(signal)
    }
    if (!candidate && ticket !== generation) {
      await quietly(backend.close(id))
      throw superseded()
    }

    const fileIdx = pickFile(session.files, request.fileIdx, request.filename)
    if (fileIdx === undefined) {
      await quietly(backend.close(id))
      throw new Error('This torrent has no playable file.')
    }

    const activating = backend.activate(magnet, id, fileIdx, candidate)
    try {
      session = await abortable(activating, signal)
    } catch (error) {
      if (signal?.aborted) {
        // Activation may still succeed after the abort; close it when it settles.
        void activating.then(
          () => backend.close(id).catch(() => undefined),
          () => backend.close(id).catch(() => undefined),
        )
      } else {
        await quietly(backend.close(id))
      }
      throw error
    }

    const handle: TorrentHandle = {
      id,
      url: `${session.baseUrl}/stream/${fileIdx}`,
      fileIdx,
    }
    if (signal?.aborted) {
      await quietly(backend.close(id))
      throw abortReason(signal)
    }
    if (!candidate && ticket !== generation) {
      await quietly(backend.close(id))
      throw superseded()
    }
    return handle
  }

  return {
    preload(requests) {
      if (current) return () => undefined
      for (const key of warm.keys()) discard(key)
      const hashes = new Set<string>()
      const group = new Map<string, AbortController>()
      for (const request of requests) {
        const hash = request.infoHash.toLowerCase()
        if (hashes.has(hash)) continue
        hashes.add(hash)
        const key = keyFor(request)
        const abort = new AbortController()
        const handle = prepare(request, abort.signal, hashes.size)
        warm.set(key, { abort, handle })
        group.set(key, abort)
        void handle.catch(() => {
          if (warm.get(key)?.abort === abort) warm.delete(key)
        })
        if (hashes.size === 2) break
      }
      const release = () => {
        clearTimeout(timer)
        for (const [key, abort] of group) if (warm.get(key)?.abort === abort) discard(key)
      }
      const timer = setTimeout(release, 15_000)
      return release
    },

    async start(request, signal) {
      signal?.throwIfAborted()
      const key = keyFor(request)
      const ticket = ++generation
      const chosen = warm.get(key)
      warm.delete(key)
      for (const other of warm.keys()) discard(other)
      let handle: TorrentHandle
      if (chosen) {
        try {
          handle = await abortable(chosen.handle, signal)
        } catch (error) {
          if (signal?.aborted) {
            chosen.abort.abort()
            void chosen.handle.then(({ id }) => quietly(backend.close(id)), () => undefined)
          }
          throw error
        }
      } else {
        handle = await prepare(request, signal)
      }
      if (signal?.aborted || ticket !== generation) {
        await quietly(backend.close(handle.id))
        throw signal?.aborted ? abortReason(signal) : superseded()
      }
      const previous = current
      current = handle
      if (previous && previous.id !== handle.id) await quietly(backend.close(previous.id))
      return handle
    },

    status(id) {
      return backend.status(id)
    },

    async stop(id) {
      if (current?.id === id) current = undefined
      await backend.close(id)
    },
  }
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    void promise.catch(() => undefined)
    return Promise.reject(abortReason(signal))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error instanceof Error ? error : new Error('The torrent request failed.'))
      },
    )
  })
}

function abortReason(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason
  return abortError('The torrent request was cancelled.')
}

function superseded(): Error {
  return abortError('The torrent request was superseded by a newer source.')
}

function abortError(message: string): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

async function quietly(work: Promise<void>): Promise<void> {
  try {
    await work
  } catch {
    // Teardown is best effort; the source is already gone.
  }
}
