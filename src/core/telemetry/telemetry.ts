import type { RoomPhase, RoomRole } from '../room/roomModels'
import { sanitizeDevice } from './device'
import type { Device } from './device'
import { RoomMeter, WatchMeter } from './meters'
import { buildBatch, maxBatchEvents, TelemetryQueue, telemetryEventType } from './telemetryQueue'
import type { TelemetryBatch, TelemetryEvent, TelemetryPlatform } from './telemetryQueue'

/** The slice of localStorage the queue needs; a map in tests, the real one in the app. */
export interface TelemetryStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface TelemetryOptions {
  /** Durable key/value store; queue and install ID survive a restart. */
  storage: TelemetryStorage
  /** The app version shown on the dashboard, for example "0.4.2". */
  version: string
  /** Platform reported in each batch envelope; defaults to desktop. */
  platform?: TelemetryPlatform
  /** Collects the coarse machine facts; only called once, when the first batch is built. */
  device: () => Promise<Device>
  /** POSTs one batch; true when the server stored it. */
  send: (batch: TelemetryBatch) => Promise<boolean>
}

const installKey = 'tandem.telemetry.install'
const queueKey = 'tandem.telemetry.queue'
const openGapMs = 5 * 60_000
const retryStepMs = 15_000
const maxRetryDoublings = 4
const roomPhases: ReadonlySet<string> = new Set<RoomPhase>(['idle', 'connecting', 'live', 'reconnecting', 'ended', 'error'])

/**
 * Usage counts without an account, the desktop counterpart of the Android Telemetry class. Every
 * install gets a random UUID the first time it runs, and the app reports a few facts about itself:
 * when it came to the foreground, how long the player was really playing, when a title started or
 * finished (film or series, never which one) and when a watch-together room went live or ended (as
 * host or guest). Nothing about what was watched or who is watching.
 *
 * The queue lives in storage so an offline machine keeps its events until the next flush; the
 * server drops a batch it has already seen, so a retry after a lost response counts once. Every
 * public method is synchronous and swallows its own failures: telemetry must never break playback
 * or startup, and never leave an unhandled rejection behind.
 */
export class Telemetry {
  /** Created once per install; a reinstall or a wiped store reads as a new user. */
  readonly installId: string

  private readonly storage: TelemetryStorage
  private readonly version: string
  private readonly platform: TelemetryPlatform
  private readonly device: () => Promise<Device>
  private readonly send: (batch: TelemetryBatch) => Promise<boolean>
  private readonly queue: TelemetryQueue
  private readonly meter = new WatchMeter()
  private readonly rooms = new RoomMeter()
  private facts?: Device
  private lastOpenAt = 0
  private retryAt = 0
  private failures = 0
  private active?: Promise<void>

  constructor(options: TelemetryOptions) {
    this.storage = options.storage
    this.version = options.version
    this.platform = options.platform ?? 'desktop'
    this.device = options.device
    this.send = options.send
    this.installId = this.restoreInstallId()
    this.queue = new TelemetryQueue()
    this.queue.restore(this.read(queueKey))
  }

  /**
   * The app came to the foreground. Opening and closing it every minute is still one open, so a
   * quick glance at the player does not read as a new session; the five-minute gap matches Android.
   */
  appForeground(): void {
    const now = Date.now()
    if (now - this.lastOpenAt >= openGapMs) {
      this.lastOpenAt = now
      this.enqueue({ k: 'open', at: now })
    }
    void this.flush()
  }

  /** The app went to the background: the process may not come back, so send what is held. */
  appBackground(): void {
    void this.flush()
  }

  /**
   * Called about twice a second while the player screen is open. `playing` is whether the player
   * is rendering right now, so buffering and a paused film add nothing.
   */
  playerTick(playing: boolean): void {
    if (!playing) {
      this.meter.pause()
      return
    }
    // Match Android elapsedRealtime for intervals, wall time for the event.
    const seconds = this.meter.tick(performance.now())
    if (seconds > 0) this.record({ k: 'watch', s: seconds, at: Date.now() })
  }

  /** A title started playing. `type` is movie or series, never which one. */
  play(type?: string): void {
    this.record(this.titleEvent('play', type))
  }

  /** A title was watched to the end. */
  watched(type?: string): void {
    this.record(this.titleEvent('watched', type))
  }

  /**
   * The watch-together room changed phase. A session counts from the room going live until it
   * ends or is left; a reconnect inside the room is the same session.
   */
  room(phase: RoomPhase, role?: RoomRole): void {
    if (!roomPhases.has(phase)) return
    const cleanRole = role === 'host' || role === 'guest' ? role : undefined
    const event = this.rooms.phase(phase, cleanRole, Date.now())
    if (event) this.record(event)
  }

  /**
   * Sends the oldest batches, oldest first, until the queue is empty or a batch fails. Only one
   * flush runs at a time: a second call joins the one in flight instead of sending twice. The
   * returned promise settles when that attempt is done, for a quit path that wants to wait; every
   * other caller can ignore it.
   */
  flush(): Promise<void> {
    if (this.active) return this.active
    if (this.queue.size === 0) return Promise.resolve()
    const active = this.drain().catch(() => undefined)
    this.active = active
    void active.finally(() => {
      if (this.active === active) this.active = undefined
    })
    return active
  }

  private titleEvent(kind: 'play' | 'watched', type: string | undefined): TelemetryEvent {
    const event: TelemetryEvent = { k: kind, at: Date.now() }
    if (type !== undefined) {
      const clean = telemetryEventType(type)
      if (clean !== undefined) event.t = clean
    }
    return event
  }

  private record(event: TelemetryEvent): void {
    this.enqueue(event)
    if (Date.now() >= this.retryAt) void this.flush()
  }

  private enqueue(event: TelemetryEvent): void {
    this.queue.add(event)
    this.write(queueKey, this.queue.encode())
  }

  private async drain(): Promise<void> {
    while (this.queue.size > 0) {
      const batch = this.queue.batch(maxBatchEvents)
      if (batch.length === 0) return
      if (!(await this.deliver(batch))) return
    }
  }

  /** One batch; a failure keeps the queue and waits a little longer before the next event tries. */
  private async deliver(batch: TelemetryEvent[]): Promise<boolean> {
    let delivered = false
    try {
      const device = await this.deviceFacts()
      delivered = (await this.send(buildBatch(this.installId, this.version, device, batch, this.platform))) === true
    } catch {
      delivered = false
    }
    if (delivered) {
      this.queue.acknowledge(batch)
      this.write(queueKey, this.queue.encode())
      this.failures = 0
      this.retryAt = 0
    } else {
      this.failures += 1
      this.retryAt = Date.now() + retryStepMs * 2 ** Math.min(this.failures - 1, maxRetryDoublings)
    }
    return delivered
  }

  /** Device facts are collected once per run, like Android; a failed collection is retried. */
  private async deviceFacts(): Promise<Device> {
    if (this.facts === undefined) this.facts = sanitizeDevice(await this.device())
    return this.facts
  }

  private restoreInstallId(): string {
    const saved = this.read(installKey)?.trim()
    if (saved && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(saved)) return saved
    const id = crypto.randomUUID()
    this.write(installKey, id)
    return id
  }

  private read(key: string): string | null {
    try {
      return this.storage.getItem(key)
    } catch {
      return null
    }
  }

  private write(key: string, value: string): void {
    try {
      this.storage.setItem(key, value)
    } catch {
      // A full or blocked store loses durability, never the running app.
    }
  }
}
