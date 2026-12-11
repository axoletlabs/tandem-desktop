import { cleanName, decodeFrame, frameBoolean, frameObject, frameString, maxFrameChars } from './roomProtocol'
import type { RoomFrame } from './roomProtocol'
import type { RoomRole } from './roomModels'

/** The transport contract: the coordinator knows nothing about sockets. */
export interface RoomPeer {
  /** Queue one JSON frame. Returns false if the peer is already gone. */
  send(frame: RoomFrame): boolean
  close(): void
  isOpen(): boolean
}

export interface RoomConnection {
  receive(text: string): void
  closed(): void
}

export interface RoomCoordinatorOptions {
  now?: () => number
  /** Schedules a delayed task and returns a canceller. */
  schedule?: (delayMs: number, action: () => void) => () => void
  generateCode?: () => string
}

interface Guest {
  id: string
  name: string
  joinedAt: number
  connected: boolean
  timer: (() => void) | null
}

interface Pending {
  peer: RoomPeer
  rid: string | null
  kind: string
  at: number
}

interface Room {
  host: RoomPeer | null
  hostName: string
  createdAt: number
  guests: Map<RoomPeer, Guest>
  banned: Set<string>
  state: RoomFrame | null
  pending: Map<string, Pending>
  seq: number
  guestSeq: number
}

interface ConnectionState {
  peer: RoomPeer
  role: RoomRole | null
  code: string | null
  lastRequestAt: number
  closed: boolean
}

type Outbound =
  | { type: 'send'; peer: RoomPeer; frame: RoomFrame }
  | { type: 'close'; peer: RoomPeer; delayMs: number }

const requestGapMs = 5_000
const maxPending = 12
const maxGuests = 8

/** A dropped guest stays on the roster as "reconnecting" for this long. */
const dropGraceMs = 30_000

/** Give a kicked/banned/ended socket a moment to receive its goodbye frame. */
const closeGraceMs = 30

/** Six unambiguous characters, matching `CODE_CHARS` in the server and room engine. */
const codeAlphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const codeLimit = 256 - (256 % codeAlphabet.length)

function randomCode(): string {
  let code = ''
  while (code.length < 6) {
    const [byte] = globalThis.crypto.getRandomValues(new Uint8Array(1))
    if (byte < codeLimit) code += codeAlphabet.charAt(byte % codeAlphabet.length)
  }
  return code
}

const defaultSchedule = (delayMs: number, action: () => void): (() => void) => {
  const timer = setTimeout(action, delayMs)
  return () => clearTimeout(timer)
}

/** JS `text(value, max)`: only strings survive, then truncate. */
function textValue(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

/** JS `anyString`: primitive content becomes text; objects and null do not. */
function anyString(frame: RoomFrame, name: string): string | undefined {
  const value = frame[name]
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return undefined
}

/**
 * Transport-free port of the Android `RoomCoordinator`.
 *
 * The coordinator owns rooms on the host side: identities, roster, the request tray,
 * rate limits, kick/ban and the drop grace that keeps a reconnecting guest on the roster.
 * It knows nothing about sockets. Timers are injected so tests can drive time by hand.
 */
export class RoomCoordinator {
  private readonly now: () => number
  private readonly scheduleTask: (delayMs: number, action: () => void) => () => void
  private readonly generateCode: () => string
  private readonly rooms = new Map<string, Room>()
  private readonly connections = new Set<ConnectionState>()

  /** Cancellers for guest drop-grace timers and delayed closes. */
  private readonly timers = new Set<() => void>()

  constructor(options: RoomCoordinatorOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.scheduleTask = options.schedule ?? defaultSchedule
    this.generateCode = options.generateCode ?? randomCode
  }

  connect(peer: RoomPeer): RoomConnection {
    const connection: ConnectionState = { peer, role: null, code: null, lastRequestAt: 0, closed: false }
    this.connections.add(connection)
    return {
      receive: (text: string) => {
        if (text.length > maxFrameChars) return
        const frame = decodeFrame(text)
        if (!frame) return
        this.handle(connection, frame)
      },
      closed: () => {
        this.closeConnection(connection)
      },
    }
  }

  shutdown(): void {
    const closing = [...this.connections]
    for (const connection of closing) this.closeConnection(connection)
    // Leave already-scheduled guest closes alone: they deliver the end frame's socket
    // close. Drop-grace timers that fire later find a cleared room and do nothing.
    this.connections.clear()
    this.rooms.clear()
    this.timers.clear()
  }

  // ---------------------------------------------------------------- frames

  private handle(connection: ConnectionState, frame: RoomFrame): void {
    switch (frameString(frame, 't')) {
      case 'create':
        this.create(connection, frame)
        break
      case 'join':
        this.join(connection, frame)
        break
      case 'state':
        this.state(connection, frame)
        break
      case 'kick':
        this.kick(connection, frame)
        break
      case 'req':
        this.request(connection, frame)
        break
      case 'resolve':
        this.resolve(connection, frame)
        break
      case 'ping':
        this.dispatch([{ type: 'send', peer: connection.peer, frame: { t: 'pong' } }])
        break
      default:
        break
    }
  }

  private create(connection: ConnectionState, frame: RoomFrame): void {
    const out: Outbound[] = []
    try {
      if (connection.closed || connection.role !== null) return
      let code = this.generateCode()
      let guard = 0
      while (this.rooms.has(code) && guard < 1_000) {
        guard += 1
        code = this.generateCode()
      }
      const room: Room = {
        host: connection.peer,
        hostName: cleanName(frame['name'], 'Host'),
        createdAt: this.now(),
        guests: new Map(),
        banned: new Set(),
        state: null,
        pending: new Map(),
        seq: 0,
        guestSeq: 0,
      }
      this.rooms.set(code, room)
      connection.role = 'host'
      connection.code = code
      out.push({ type: 'send', peer: connection.peer, frame: { t: 'room', code } })
      this.rosterLocked(room, out)
    } finally {
      this.dispatch(out)
    }
  }

  private join(connection: ConnectionState, frame: RoomFrame): void {
    const out: Outbound[] = []
    try {
      if (connection.closed) return
      const wantedCode = (anyString(frame, 'code') ?? '').toUpperCase()
      const room = this.rooms.get(wantedCode)
      if (!room) {
        out.push({ type: 'send', peer: connection.peer, frame: err('That room is not open on this address.') })
        return
      }
      if (connection.role !== null) return

      const wanted = this.guestName(room, frame['name'])
      if (room.banned.has(wanted.toLowerCase())) {
        out.push({ type: 'send', peer: connection.peer, frame: kicked('The host removed you from this room.') })
        out.push({ type: 'close', peer: connection.peer, delayMs: closeGraceMs })
        return
      }

      const wantedKey = wanted.toLowerCase()
      const rejoin = [...room.guests.entries()].find(
        ([, guest]) => !guest.connected && guest.name.toLowerCase() === wantedKey,
      )

      if (!rejoin && room.guests.size >= maxGuests) {
        out.push({ type: 'send', peer: connection.peer, frame: err('This room is full.') })
        return
      }

      let guest: Guest
      if (rejoin) {
        const [oldPeer, existing] = rejoin
        if (existing.timer) this.cancelTimer(existing.timer)
        room.guests.delete(oldPeer)
        existing.connected = true
        existing.timer = null
        guest = existing
        room.guests.set(connection.peer, guest)
      } else {
        guest = { id: `g${++room.guestSeq}`, name: wanted, joinedAt: this.now(), connected: true, timer: null }
        room.guests.set(connection.peer, guest)
      }

      connection.role = 'guest'
      connection.code = wantedCode
      const roomFrame: RoomFrame = { t: 'room', code: wantedCode }
      if (room.state) roomFrame['state'] = room.state
      roomFrame['selfId'] = guest.id
      roomFrame['selfName'] = guest.name
      out.push({ type: 'send', peer: connection.peer, frame: roomFrame })
      this.rosterLocked(room, out)
    } finally {
      this.dispatch(out)
    }
  }

  private state(connection: ConnectionState, frame: RoomFrame): void {
    const out: Outbound[] = []
    try {
      if (connection.closed || connection.role !== 'host') return
      const room = this.roomFor(connection)
      if (!room) return
      const stored: RoomFrame = {}
      for (const [key, value] of Object.entries(frame)) if (key !== 'at') stored[key] = value
      stored['at'] = this.now()
      room.state = stored
      for (const guestPeer of room.guests.keys()) {
        out.push({ type: 'send', peer: guestPeer, frame: stored })
      }
    } finally {
      this.dispatch(out)
    }
  }

  private kick(connection: ConnectionState, frame: RoomFrame): void {
    const out: Outbound[] = []
    try {
      if (connection.closed || connection.role !== 'host') return
      const room = this.roomFor(connection)
      if (!room) return
      const id = textValue(frame['id'], 40)
      const found = [...room.guests.entries()].find(([, guest]) => guest.id === id)
      if (!found) return
      const [guestPeer, guest] = found
      if (guest.timer) this.cancelTimer(guest.timer)
      room.guests.delete(guestPeer)
      room.banned.add(guest.name.toLowerCase())
      this.dropPendingFor(room, guestPeer)
      out.push({ type: 'send', peer: guestPeer, frame: kicked('The host removed you from the room.') })
      out.push({ type: 'close', peer: guestPeer, delayMs: closeGraceMs })
      this.rosterLocked(room, out)
    } finally {
      this.dispatch(out)
    }
  }

  private request(connection: ConnectionState, frame: RoomFrame): void {
    const out: Outbound[] = []
    try {
      if (connection.closed || connection.role !== 'guest') return
      const room = this.roomFor(connection)
      if (!room) return
      const rid = textValue(frame['rid'], 40) || null
      const kind = frameString(frame, 'kind')
      if (!kind) return
      const now = this.now()

      const deny = (reason: string, message: string): void => {
        const result: RoomFrame = { t: 'req-result' }
        if (rid !== null) result['rid'] = rid
        result['ok'] = false
        result['kind'] = kind
        result['reason'] = reason
        result['message'] = message
        out.push({ type: 'send', peer: connection.peer, frame: result })
      }

      if (kind !== 'pause' && kind !== 'play' && kind !== 'movie') return
      if (now - connection.lastRequestAt < requestGapMs) {
        deny('rate', 'One request every few seconds.')
        return
      }
      if (room.pending.size >= maxPending) {
        deny('busy', 'The host already has a full request tray.')
        return
      }
      const payload = this.cleanPayload(kind, frame['payload'])
      if (!payload) {
        deny('bad', 'That request had nothing in it.')
        return
      }

      connection.lastRequestAt = now
      const id = `r${++room.seq}`
      room.pending.set(id, { peer: connection.peer, rid, kind, at: now })
      const hostPeer = room.host
      if (hostPeer) {
        const requester = room.guests.get(connection.peer)?.name ?? ''
        const guestFrame: RoomFrame = { t: 'guest-req', id, code: connection.code, kind }
        if (requester) guestFrame['name'] = requester
        if (Object.keys(payload).length > 0) guestFrame['payload'] = payload
        guestFrame['at'] = now
        out.push({ type: 'send', peer: hostPeer, frame: guestFrame })
      }
    } finally {
      this.dispatch(out)
    }
  }

  private resolve(connection: ConnectionState, frame: RoomFrame): void {
    const out: Outbound[] = []
    try {
      if (connection.closed || connection.role !== 'host') return
      const room = this.roomFor(connection)
      if (!room) return
      const id = anyString(frame, 'id') ?? ''
      const entry = room.pending.get(id)
      if (!entry) return
      room.pending.delete(id)
      const result: RoomFrame = { t: 'req-result', id }
      if (entry.rid !== null) result['rid'] = entry.rid
      result['ok'] = frameBoolean(frame, 'ok') ?? false
      result['kind'] = entry.kind
      const message = textValue(frame['message'], 160)
      if (message) result['message'] = message
      out.push({ type: 'send', peer: entry.peer, frame: result })
    } finally {
      this.dispatch(out)
    }
  }

  // ------------------------------------------------------------- lifecycle

  private closeConnection(connection: ConnectionState): void {
    const out: Outbound[] = []
    try {
      if (connection.closed) return
      connection.closed = true
      this.connections.delete(connection)

      if (connection.role === 'host') {
        const room = this.roomFor(connection)
        if (!room) return
        if (room.host !== connection.peer) return
        // A LAN host that goes away takes the Wi-Fi listener with it, so there is
        // nothing to come back to: the screening ends for everyone now. Only the
        // relay can hand a host its room back after a drop.
        const end: RoomFrame = { t: 'state', playing: false, end: true, at: this.now() }
        for (const guestPeer of room.guests.keys()) {
          out.push({ type: 'send', peer: guestPeer, frame: end })
          out.push({ type: 'close', peer: guestPeer, delayMs: closeGraceMs })
        }
        for (const guest of room.guests.values()) if (guest.timer) this.cancelTimer(guest.timer)
        if (connection.code !== null) this.rooms.delete(connection.code)
      } else if (connection.role === 'guest') {
        const room = this.roomFor(connection)
        if (!room) return
        const guest = room.guests.get(connection.peer)
        if (!guest) return
        guest.connected = false
        this.dropPendingFor(room, connection.peer)
        if (guest.timer) this.cancelTimer(guest.timer)
        guest.timer = this.scheduleTimer(dropGraceMs, () => {
          const rosterOut: Outbound[] = []
          if (!guest.connected && room.guests.get(connection.peer) === guest) {
            room.guests.delete(connection.peer)
            this.rosterLocked(room, rosterOut)
          }
          this.dispatch(rosterOut)
        })
        this.rosterLocked(room, out)
      }
    } finally {
      this.dispatch(out)
    }
  }

  // --------------------------------------------------------------- helpers

  private roomFor(connection: ConnectionState): Room | undefined {
    return connection.code === null ? undefined : this.rooms.get(connection.code)
  }

  private rosterLocked(room: Room, out: Outbound[]): void {
    if (room.host) out.push({ type: 'send', peer: room.host, frame: this.rosterFrame(room, room.host) })
    for (const peer of room.guests.keys()) out.push({ type: 'send', peer, frame: this.rosterFrame(room, peer) })
  }

  private rosterFrame(room: Room, selfPeer: RoomPeer): RoomFrame {
    const host: RoomFrame = {
      id: 'host',
      name: room.hostName,
      joinedAt: room.createdAt,
      connected: room.host?.isOpen() === true,
    }
    if (selfPeer === room.host) host['self'] = true
    const guests = [...room.guests.entries()]
      .sort((left, right) => left[1].joinedAt - right[1].joinedAt)
      .map(([peer, guest]) => this.participant(guest, peer === selfPeer))
    return { t: 'roster', host, guests, at: this.now() }
  }

  private participant(guest: Guest, self: boolean): RoomFrame {
    const frame: RoomFrame = {
      id: guest.id,
      name: guest.name,
      joinedAt: guest.joinedAt,
      connected: guest.connected,
    }
    if (self) frame['self'] = true
    return frame
  }

  private dropPendingFor(room: Room, peer: RoomPeer): void {
    const doomed = [...room.pending.entries()].filter(([, pending]) => pending.peer === peer).map(([id]) => id)
    for (const id of doomed) room.pending.delete(id)
  }

  private guestName(room: Room, raw: unknown): string {
    const wanted = cleanName(raw, '')
    if (wanted) return wanted
    let n = room.guestSeq + 1
    const taken = new Set([...room.guests.values()].map((guest) => guest.name.toLowerCase()))
    while (taken.has(`guest ${n}`)) n += 1
    return `Guest ${n}`
  }

  /**
   * Only the fields the host needs travel on. Mirrors `cleanPayload` in roomEngine.ts:
   * movie asks must carry a real IMDb id and a title; everything else is dropped.
   */
  private cleanPayload(kind: string, payload: unknown): RoomFrame | null {
    const object = frameObject(payload)
    if (!object) return kind === 'movie' ? null : {}
    if (kind !== 'movie') return {}
    const imdbId = textValue(object['imdbId'], 40)
    const title = textValue(object['title'], 120)
    if (!/^tt\d{5,10}$/.test(imdbId) || !title) return null
    const poster = textValue(object['poster'], 400)
    const query = textValue(object['query'], 120)
    const frame: RoomFrame = { imdbId, title }
    if (poster) frame['poster'] = poster
    if (query) frame['query'] = query
    return frame
  }

  private scheduleTimer(delayMs: number, action: () => void): () => void {
    let cancel: (() => void) | null = null
    const canceller = this.scheduleTask(delayMs, () => {
      if (cancel) this.timers.delete(cancel)
      action()
    })
    cancel = canceller
    this.timers.add(canceller)
    return canceller
  }

  private cancelTimer(cancel: () => void): void {
    this.timers.delete(cancel)
    cancel()
  }

  private dispatch(out: Outbound[]): void {
    for (const item of out) {
      if (item.type === 'send') {
        if (item.peer.isOpen()) {
          try {
            item.peer.send(item.frame)
          } catch {
            // A broken transport is handled by that transport's close callback.
          }
        }
      } else {
        this.scheduleTimer(item.delayMs, () => {
          try {
            item.peer.close()
          } catch {
            // Already gone.
          }
        })
      }
    }
  }
}

function err(message: string, reason?: string): RoomFrame {
  return { t: 'err', msg: message, ...(reason ? { reason } : {}) }
}

function kicked(message: string): RoomFrame {
  return { t: 'kicked', msg: message }
}
