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
  downloadBytesPerSecond: number
  peers: number
  message?: string
}

export interface TorrentEngine {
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
  open(magnet: string): Promise<TorrentSession>
  activate(magnet: string, id: string, fileIdx: number): Promise<TorrentSession>
  status(id: string): Promise<TorrentStatus>
  close(id: string): Promise<void>
}

export function magnetFor(request: TorrentRequest): string {
  return buildMagnet(request.infoHash, trackersWithDefaults(request.trackers ?? []))
}

export function createTorrentEngine(backend: TorrentBackend): TorrentEngine {
  let generation = 0
  let current: TorrentHandle | undefined

  return {
    async start(request, signal) {
      signal?.throwIfAborted()
      const magnet = magnetFor(request)
      const ticket = ++generation
      const opening = backend.open(magnet)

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
      if (ticket !== generation) {
        await quietly(backend.close(id))
        throw superseded()
      }

      const fileIdx = pickFile(session.files, request.fileIdx, request.filename)
      if (fileIdx === undefined) {
        await quietly(backend.close(id))
        throw new Error('This torrent has no playable file.')
      }

      const activating = backend.activate(magnet, id, fileIdx)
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
      if (ticket !== generation) {
        await quietly(backend.close(id))
        throw superseded()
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
