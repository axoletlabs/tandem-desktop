export interface CacheStorageBackend {
  get(key: string): Promise<string | undefined>
  put(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
  keys(): Promise<string[]>
  clear(): Promise<void>
}

export interface CachedResponse {
  body: string
  fetchedAt: number
  isFresh(ttlMs: number, now?: number): boolean
}

const maxEntries = 300
const maxBytes = 16 * 1024 * 1024
const pruneEvery = 8
const header = /^v1:(\d+)\n/
const encoder = new TextEncoder()

export class DiskCache {
  private writes = 0
  private pending = Promise.resolve()

  constructor(private readonly backend: CacheStorageBackend, private readonly clock = Date.now) {}

  async read(key: string): Promise<CachedResponse | undefined> {
    try {
      const location = await storageKey(key)
      const value = await this.backend.get(location)
      if (value === undefined) return
      const match = header.exec(value)
      const fetchedAt = Number(match?.[1])
      if (!match || !Number.isSafeInteger(fetchedAt)) {
        await this.backend.remove(location)
        return
      }
      return {
        fetchedAt,
        body: value.slice(match[0].length),
        isFresh: (ttlMs, now = this.clock()) => now >= fetchedAt && now - fetchedAt <= ttlMs,
      }
    } catch {
      return undefined
    }
  }

  write(key: string, body: string): Promise<void> {
    return this.enqueue(async () => {
      const value = `v1:${this.clock()}\n${body}`
      if (encoder.encode(value).byteLength > maxBytes) return
      await this.backend.put(await storageKey(key), value)
      if (++this.writes % pruneEvery === 0) await this.prune()
    })
  }

  clear(): Promise<void> {
    // Background writes are best effort. A user-initiated clear needs an
    // acknowledgement, but a failure must not block later writes or retries.
    const cleared = this.pending.then(() => this.backend.clear())
    this.pending = cleared.catch(() => undefined)
    return cleared
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    this.pending = this.pending.then(work).catch(() => undefined)
    return this.pending
  }

  private async prune(): Promise<void> {
    const stored = await this.backend.keys()
    const entries = await Promise.all(stored.map(async (key) => {
      const value = await this.backend.get(key)
      return {
        key,
        fetchedAt: Number(header.exec(value ?? '')?.[1] ?? 0),
        bytes: value === undefined ? 0 : encoder.encode(value).byteLength,
      }
    }))
    entries.sort((a, b) => a.fetchedAt - b.fetchedAt)
    let remaining = entries.length
    let bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0)
    for (const entry of entries) {
      if (remaining <= maxEntries && bytes <= maxBytes) break
      await this.backend.remove(entry.key)
      remaining -= 1
      bytes -= entry.bytes
    }
  }
}

async function storageKey(input: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(input))
  const hex = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex}.cache`
}
