import { isObject } from '../stremio/json'
import { readContinueItem, readMediaItem } from './stremioLibrary'
import type { MediaItem } from './stremioLibrary'
import type { PushItemOptions } from './stremioSync'

type WriteOptions = Omit<PushItemOptions, 'signal'>

interface LibraryWrite {
  item: MediaItem
  options: WriteOptions
}

interface OutboxStorage {
  get(key: string): string | null
  set(key: string, value: string): void
}

function readWrites(text: string | null): LibraryWrite[] {
  try {
    const raw: unknown = text ? JSON.parse(text) : null
    if (!Array.isArray(raw)) return []
    return raw.flatMap((entry: unknown): LibraryWrite[] => {
      if (!isObject(entry) || !isObject(entry.options)) return []
      const item = readMediaItem(entry.item)
      if (!item) return []
      const { inLibrary, progress, clearProgress, removed } = entry.options
      return [{
        item,
        options: {
          inLibrary: typeof inLibrary === 'boolean' || inLibrary === null ? inLibrary : undefined,
          progress: readContinueItem(progress),
          clearProgress: clearProgress === true,
          removed: removed === true,
        },
      }]
    })
  } catch {
    return []
  }
}

/** Unsent library changes survive a failed request and retry before the next account pull. */
export class LibraryOutbox {
  private readonly writes: Map<string, LibraryWrite>
  private active?: Promise<void>
  private revision = 0

  constructor(private readonly storage: OutboxStorage, private readonly key: string) {
    this.writes = new Map(readWrites(storage.get(key)).map((write) => [write.item.id, write]))
  }

  get version(): number {
    return this.revision
  }

  add(item: MediaItem, options: WriteOptions): void {
    const previous = this.writes.get(item.id)
    this.writes.set(item.id, { item, options: { ...previous?.options, ...options } })
    this.revision += 1
    this.save()
  }

  async flush(send: (item: MediaItem, options: WriteOptions) => Promise<void>, signal: AbortSignal): Promise<void> {
    if (this.active) return this.active
    this.active = this.drain(send, signal)
    try { await this.active }
    finally { this.active = undefined }
  }

  private async drain(send: (item: MediaItem, options: WriteOptions) => Promise<void>, signal: AbortSignal): Promise<void> {
    while (this.writes.size) {
      for (const [id, write] of this.writes) {
        signal.throwIfAborted()
        await send(write.item, write.options)
        signal.throwIfAborted()
        if (this.writes.get(id) === write) {
          this.writes.delete(id)
          this.save()
        }
      }
    }
  }

  private save(): void {
    this.storage.set(this.key, JSON.stringify([...this.writes.values()]))
  }
}
