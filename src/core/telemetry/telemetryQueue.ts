import type { Device } from './device'

/** Events held while offline; about three hours of watching, like the Android queue. */
export const maxQueueEvents = 200
/** Oldest batch sent first; a phone-sized batch keeps the server request small. */
export const maxBatchEvents = 100

/**
 * One event, in the exact shape the server accepts from Android: a kind, optional whole seconds,
 * the wall-clock time in milliseconds, and the room role or title type when the kind carries one.
 * `s`, `r` and `t` are only written when they have a value, so an open is just `{k, at}`.
 */
export interface TelemetryEvent {
  /** open, watch, play, watched, room or room-end. */
  k: string
  /** Whole seconds; watch length and room session length only. */
  s?: number
  at: number
  /** host or guest, for the room kinds only. */
  r?: string
  /** movie or series, for play and watched only. */
  t?: string
}

/** Target platform tag reported with each telemetry batch. */
export type TelemetryPlatform = 'desktop' | 'web'

/** The POST body: the install ID, the app version, the platform tag, device facts and events. */
export interface TelemetryBatch {
  install: string
  v: string
  platform: TelemetryPlatform
  device: Device
  events: TelemetryEvent[]
}

/** Event kinds are our own lowercase words; anything else from restored storage is dropped. */
export function telemetryEventKind(value: string): string {
  const kind = value.toLowerCase()
  return ['open', 'play', 'watched', 'watch', 'room', 'room-end'].includes(kind) ? kind : ''
}

/** A title type is a short lowercase word like movie or series, never the title itself. */
export function telemetryEventType(value: string): string | undefined {
  const clean = value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 16)
  return clean === 'movie' || clean === 'series' ? clean : undefined
}

/** The wire form of an event: zero seconds and empty optional strings never leave a field. */
export function wireEvent(event: TelemetryEvent): TelemetryEvent {
  const wire: TelemetryEvent = { k: event.k, at: event.at }
  if (event.s !== undefined && event.s > 0) wire.s = event.s
  if (event.r !== undefined && event.r.length > 0) wire.r = event.r
  if (event.t !== undefined && event.t.length > 0) wire.t = event.t
  return wire
}

/** The events waiting to be sent, oldest first, capped so an offline machine never grows without bound. */
export class TelemetryQueue {
  private readonly events: TelemetryEvent[] = []

  constructor(private readonly maxEvents: number = maxQueueEvents) {}

  get size(): number {
    return this.events.length
  }

  /** False when the queue was full and the oldest event made room for this one. */
  add(event: TelemetryEvent): boolean {
    const kept = this.events.length < this.maxEvents
    if (!kept) this.events.shift()
    this.events.push(event)
    return kept
  }

  batch(limit: number): TelemetryEvent[] {
    return this.events.slice(0, Math.max(0, limit))
  }

  acknowledge(batch: TelemetryEvent[]): void {
    // Overflow during a slow POST may already have evicted the oldest entries.
    const sent = new Set(batch)
    while (this.events.length && sent.has(this.events[0])) this.events.shift()
  }

  encode(): string {
    return JSON.stringify(this.events.map(wireEvent))
  }

  /**
   * Restores the queue from storage, keeping only entries with a known kind and a real timestamp.
   * Corrupt or foreign JSON is ignored: a bad queue is worth less than a working app, so the
   * telemetry layer starts empty rather than throwing at startup.
   */
  restore(raw: string | null): void {
    this.events.length = 0
    if (!raw) return
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) return
      for (const entry of parsed) {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
        const item = entry as Record<string, unknown>
        const kind = typeof item.k === 'string' ? telemetryEventKind(item.k) : ''
        const at = typeof item.at === 'number' && Number.isFinite(item.at) ? Math.trunc(item.at) : Number.NaN
        if (kind.length === 0 || !Number.isFinite(at)) continue
        const seconds = typeof item.s === 'number' && Number.isFinite(item.s) && item.s > 0 ? Math.trunc(item.s) : 0
        const role = item.r === 'host' || item.r === 'guest' ? item.r : undefined
        const type = typeof item.t === 'string' ? telemetryEventType(item.t) : undefined
        const event: TelemetryEvent = { k: kind, at }
        if ((kind === 'watch' || kind === 'room-end') && seconds > 0) event.s = seconds
        if ((kind === 'room' || kind === 'room-end') && role !== undefined) event.r = role
        if ((kind === 'play' || kind === 'watched') && type !== undefined) event.t = type
        this.add(event)
      }
    } catch {
      this.events.length = 0
    }
  }
}

/** The payload the server accepts, with the platform tag next to the Android fields. */
export function buildBatch(
  install: string,
  version: string,
  device: Device,
  events: TelemetryEvent[],
  platform: TelemetryPlatform = 'desktop',
): TelemetryBatch {
  return {
    install,
    v: version,
    platform,
    device,
    events: events.map(wireEvent),
  }
}
