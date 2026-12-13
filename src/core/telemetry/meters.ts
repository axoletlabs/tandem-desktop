import type { RoomPhase, RoomRole } from '../room/roomModels'
import type { TelemetryEvent } from './telemetryQueue'

/**
 * Turns room phases into one session per live room: an event when the room goes live, and one
 * with its length when it ends or is left. A reconnect inside the room is the same session, so
 * a guest whose host went away still counts as one join. A join that never reaches live is not a
 * session, and a second live after an end starts a new one.
 */
export class RoomMeter {
  private live = false
  private startedAt = 0
  private role?: string

  phase(phase: RoomPhase, role: RoomRole | undefined, nowMs: number): TelemetryEvent | null {
    if (phase === 'live' && !this.live) {
      this.live = true
      this.startedAt = nowMs
      this.role = role
      const event: TelemetryEvent = { k: 'room', at: nowMs }
      if (this.role !== undefined) event.r = this.role
      return event
    }
    if (this.live && (phase === 'idle' || phase === 'ended' || phase === 'error')) {
      this.live = false
      const event: TelemetryEvent = { k: 'room-end', s: Math.max(0, Math.floor((nowMs - this.startedAt) / 1000)), at: nowMs }
      if (this.role !== undefined) event.r = this.role
      return event
    }
    return null
  }
}

/**
 * Turns "the player was playing at this tick" into whole seconds. Real time between two
 * consecutive playing ticks is watch time; a gap longer than a few ticks means the ticker was not
 * running (the player closed, the machine slept), and the film was not playing in it either.
 */
export class WatchMeter {
  private accumulatedMs = 0
  private lastTickAt?: number

  constructor(private readonly reportEveryMs: number = 60_000) {}

  /** Whole seconds to report, or 0 while the minute is still filling up. */
  tick(nowMs: number): number {
    if (this.lastTickAt !== undefined) {
      const gap = nowMs - this.lastTickAt
      if (gap >= 1 && gap <= maxTickGapMs) this.accumulatedMs += gap
    }
    this.lastTickAt = nowMs
    if (this.accumulatedMs < this.reportEveryMs) return 0
    const seconds = Math.floor(this.accumulatedMs / 1000)
    this.accumulatedMs -= seconds * 1000
    return seconds
  }

  /** The player stopped: the next playing tick starts a fresh stretch. */
  pause(): void {
    this.lastTickAt = undefined
  }
}

const maxTickGapMs = 1_500
