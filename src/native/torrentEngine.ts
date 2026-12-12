import { mark } from './timing'
import { invoke } from '@tauri-apps/api/core'
import type { TorrentEngine, TorrentSession, TorrentStatus } from '../core/sources/torrentEngine'
import { createTorrentEngine } from '../core/sources/torrentEngine'

type NativeTorrentSession = {
  id: string
  baseUrl: string
  infoHash: string
  name: string | null
  files: Array<{
    index: number
    name: string
    path: string
    length: number
    isPad: boolean
  }>
}

const desktopOnly = 'Torrent sources need the desktop app.'

const backend = {
  async open(magnet: string): Promise<TorrentSession> {
    mark('magnet-built')
    return toSession(await call<NativeTorrentSession>('torrent_start', {
      magnet,
      fileIdx: null,
      id: null,
    }))
  },
  async activate(magnet: string, id: string, fileIdx: number): Promise<TorrentSession> {
    return toSession(await call<NativeTorrentSession>('torrent_start', { magnet, fileIdx, id }))
  },
  status(id: string): Promise<TorrentStatus> {
    return call<TorrentStatus>('torrent_status', { id })
  },
  async close(id: string): Promise<void> {
    await call<void>('torrent_stop', { id })
  },
}

export const tauriTorrentEngine: TorrentEngine = createTorrentEngine(backend)

/** Browser development has no librqbit session; refuse clearly instead of faking progress. */
export const browserTorrentEngine: TorrentEngine = {
  start: () => Promise.reject(new Error(desktopOnly)),
  status: () => Promise.reject(new Error(desktopOnly)),
  stop: () => Promise.resolve(),
}

function toSession(session: NativeTorrentSession): TorrentSession {
  return {
    id: session.id,
    baseUrl: session.baseUrl,
    infoHash: session.infoHash,
    name: session.name ?? undefined,
    files: session.files.map((file) => ({
      index: file.index,
      name: file.name,
      path: file.path,
      length: file.length,
      isPad: file.isPad,
    })),
  }
}

async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args)
  } catch (error: unknown) {
    if (error instanceof Error) throw error
    const message = typeof error === 'string' && error.trim() ? error : 'The torrent engine failed.'
    throw new Error(message)
  }
}
