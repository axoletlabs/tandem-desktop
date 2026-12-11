import { RoomCoordinator } from './roomCoordinator'
import type { RoomConnection, RoomCoordinatorOptions, RoomPeer } from './roomCoordinator'
import { guestRequestTimeoutMs, lanRoomPort, requestIsExpired } from './roomModels'
import type {
  GuestRequest,
  JoinTarget,
  MovieRequest,
  Participant,
  PlaybackSnapshot,
  RequestKind,
  RequestResult,
  RoomRole,
  RoomSession,
} from './roomModels'
import {
  RoomWire,
  decodeFrame,
  encodeFrame,
  frameBoolean,
  frameInteger,
  frameObject,
  frameString,
  readMovieRequest,
  readSnapshot,
} from './roomProtocol'
import type { RoomFrame } from './roomProtocol'
import type {
  RoomListener,
  RoomTransport,
  RoomTransportFactory,
  RoomTransportHandlers,
} from './roomTransport'

export const defaultRelayUrl = 'wss://tandem.axolet.com/relay'

const heartbeatMs = 10_000
const watchdogMs = 30_000
const retryWindowMs = 120_000
const maxTray = 12
const duplicateWindowMs = 30_000
const staleSnapshotMs = 30_000
const closeGraceMs = 200
const sweepIntervalMs = 1_000

const relayExplainer =
  'Sessions over the internet need a relay. Add a relay address in Settings, or host on the same Wi-Fi.'

/** Schedules a delayed task and returns a canceller. */
export interface WatchRoomScheduler {
  schedule(delayMs: number, task: () => void): () => void
}

export interface WatchRoomOptions {
  clock?: () => number
  scheduler?: WatchRoomScheduler
}

const defaultScheduler: WatchRoomScheduler = {
  schedule(delayMs, task) {
    const timer = setTimeout(task, delayMs)
    return () => clearTimeout(timer)
  },
}

interface AttemptEnd {
  finite: boolean
  fatal?: string
  unreachable?: boolean
}

interface Runtime {
  role: RoomRole
  local: boolean
  initialName: string
  settledName: string
  leaving: boolean
  finite: boolean
  sawRoom: boolean
  retries: number
  wire: RoomTransport | null
  retryStartedAt: number
  lastPongAt: number
  clockOffsetMs: number
  clockSamples: number
  lastSnapshotSeq: number
  coordinator: RoomCoordinator | null
  hostConnection: RoomConnection | null
  hostLoop: LoopbackPeer | null
  listener: RoomListener | null
  stops: Set<() => void>
  stopped: boolean
}

function defaultSession(): RoomSession {
  return {
    role: undefined,
    phase: 'idle',
    code: '',
    local: true,
    hostAddress: undefined,
    port: lanRoomPort,
    participants: [],
    requests: [],
    lastState: undefined,
    lastResult: undefined,
    pendingRequest: undefined,
    pendingSince: 0,
    message: undefined,
    reason: undefined,
  }
}

function reconnectDelay(retries: number): number {
  return Math.min(8_000, Math.max(1_200, 1_200 * retries))
}

const codeAlphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

/** Mirrors the coordinator's six-character alphabet for preferred-code collision fallback. */
function randomRoomCode(): string {
  let code = ''
  while (code.length < 6) {
    const [byte] = globalThis.crypto.getRandomValues(new Uint8Array(1))
    if (byte < 256 - (256 % codeAlphabet.length)) code += codeAlphabet.charAt(byte % codeAlphabet.length)
  }
  return code
}

function frameFieldObject(frame: RoomFrame, name: string): RoomFrame | null {
  return frameObject(frame[name])
}

/** Mirrors `normalizeRelay` in the proven config: default to wss, trim trailing slashes. */
function normalizeRelayUrl(raw: string): string {
  let trimmed = raw.trim()
  if (!trimmed) return ''
  if (!/^[a-z]+:\/\//i.test(trimmed)) trimmed = `wss://${trimmed}`
  trimmed = trimmed
    .replace(/^https:\/\//i, 'wss://')
    .replace(/^http:\/\//i, 'ws://')
    .replace(/\/+$/, '')
  return /^wss?:\/\/\S+$/i.test(trimmed) ? trimmed : ''
}

/** Kotlin `anyString`: any JSON primitive survives, null does not. */
function anyFrameString(frame: RoomFrame, name: string): string | undefined {
  const value = frame[name]
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return undefined
}

function readParticipant(frame: RoomFrame, fallbackId: string): Participant {
  return {
    id: frameString(frame, 'id') ?? fallbackId,
    name: frameString(frame, 'name') ?? '',
    joinedAt: frameInteger(frame, 'joinedAt') ?? 0,
    connected: frameBoolean(frame, 'connected') ?? true,
    self: frameBoolean(frame, 'self') ?? false,
  }
}

/** The host client itself when the room runs on this machine: no socket, just a queue. */
class LoopbackPeer implements RoomPeer {
  private open = true
  private draining = false
  private readonly queue: RoomFrame[] = []

  constructor(private readonly deliver: (frame: RoomFrame) => void) {}

  send(frame: RoomFrame): boolean {
    if (!this.open) return false
    this.queue.push(frame)
    if (!this.draining) {
      this.draining = true
      queueMicrotask(() => this.drain())
    }
    return true
  }

  close(): void {
    this.open = false
    this.queue.length = 0
  }

  isOpen(): boolean {
    return this.open
  }

  private drain(): void {
    while (this.open && this.queue.length) {
      const frame = this.queue.shift()
      if (frame) {
        try {
          this.deliver(frame)
        } catch {
          // A listener must not break the room's own frame pump.
        }
      }
    }
    this.draining = false
  }
}

/**
 * The room client and host, ported from `WatchRoom.kt`.
 *
 * Transport does both proven carriers through {@link RoomTransportFactory}: a LAN listener that
 * runs a {@link RoomCoordinator}, and a relay WebSocket where the server is authoritative.
 * UI/player code creates one instance, observes {@link getSession}, calls {@link broadcast}
 * every ~2 seconds and immediately after host controls.
 */
export class WatchRoom {
  private session: RoomSession = defaultSession()
  private readonly listeners = new Set<() => void>()
  private requestSeq = 0
  private closed = false
  private runtime: Runtime | null = null
  private readonly clock: () => number
  private readonly scheduler: WatchRoomScheduler

  constructor(private readonly transport: RoomTransportFactory, options: WatchRoomOptions = {}) {
    this.clock = options.clock ?? (() => Date.now())
    this.scheduler = options.scheduler ?? defaultScheduler
  }

  /** Everything the UI needs to render the room. */
  getSession(): RoomSession {
    return this.session
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  // ------------------------------------------------------------------ host

  /**
   * Host the room on this machine's LAN. Binds before resolving; a failure is reported in the
   * session as `error` rather than thrown. Pass `port = 0` for an ephemeral port.
   */
  async hostLocal(name: string, port: number = lanRoomPort, preferredCode?: string): Promise<void> {
    if (this.closed) return
    this.stopCurrentRoom(false)
    const initialName = name.trim().slice(0, 24)
    this.session = { ...defaultSession(), role: 'host', phase: 'connecting', local: true, port }
    this.notify()

    const rt = this.newRuntime('host', true, initialName)
    let listener: RoomListener
    try {
      const wanted = preferredCode?.trim().toUpperCase()
      const options: RoomCoordinatorOptions = {
        now: () => this.now(),
        schedule: (delayMs, action) => this.scheduler.schedule(delayMs, action),
      }
      if (wanted && /^[A-Z0-9]{6}$/.test(wanted)) {
        // The coordinator has no preferredCode option yet; its first generated code is ours,
        // and a collision falls through to a random one.
        let first = true
        options.generateCode = () => {
          if (first) {
            first = false
            return wanted
          }
          return randomRoomCode()
        }
      }
      rt.coordinator = new RoomCoordinator(options)
      listener = await this.transport.hostLan(port, (peer, receive) => this.acceptPeer(rt, peer, receive), (reason) => {
        if (this.runtime !== rt || rt.leaving) return
        this.stopCurrentRoom(false)
        this.session = { ...this.session, phase: 'error', message: reason }
        this.notify()
      })
    } catch (error) {
      const active = this.runtime === rt
      if (active) this.stopCurrentRoom(false)
      if (!this.closed && this.runtime === null) {
        const busy = isAddressInUse(error)
        const message = port === 0
          ? 'Could not start the room.'
          : busy
            ? `Port ${port} is already in use on this device. Close the other room and try again.`
            : `Could not start the room on port ${port}.`
        this.session = { ...this.session, phase: 'error', message }
        this.notify()
      }
      return
    }

    if (this.closed || this.runtime !== rt || rt.leaving) {
      listener.close()
      return
    }
    rt.listener = listener
    this.patch(rt, (current) => ({
      ...current,
      port: listener.port,
      hostAddress: listener.address || current.hostAddress,
    }))

    try {
      const loopback = new LoopbackPeer((frame) => this.handleFrame(rt, frame))
      rt.hostLoop = loopback
      rt.hostConnection = rt.coordinator.connect(loopback)
      rt.hostConnection.receive(encodeFrame(RoomWire.create(initialName || undefined)))
    } catch {
      this.stopCurrentRoom(false)
      if (!this.closed && this.runtime === null) {
        this.session = { ...this.session, phase: 'error', message: 'Could not start the room.' }
        this.notify()
      }
    }
  }

  /** Host through a relay WebSocket. The server is authoritative for the code it hands out. */
  hostRelay(name: string, relayUrl: string = defaultRelayUrl, preferredCode?: string): void {
    if (this.closed) return
    this.stopCurrentRoom(false)
    const reuse = preferredCode?.trim().toUpperCase()
    const code = reuse && /^[A-Z0-9]{6}$/.test(reuse) ? reuse : ''
    this.session = {
      ...defaultSession(),
      role: 'host',
      phase: 'connecting',
      local: false,
      port: lanRoomPort,
      code,
    }
    this.notify()
    const rt = this.newRuntime('host', false, name.trim().slice(0, 24))
    const url = normalizeRelayUrl(relayUrl)
    if (!url) {
      this.patch(rt, (current) => ({ ...current, phase: 'error', message: relayExplainer }))
      return
    }
    void this.hostRelayLoop(rt, url)
  }

  // ------------------------------------------------------------------ join

  /**
   * Join a room. A non-null `target.host` is the host machine on the LAN; a null host is the
   * relay whose room code is `target.code`.
   */
  join(target: JoinTarget, name: string, relayUrl: string = defaultRelayUrl): void {
    if (this.closed) return
    this.stopCurrentRoom(false)

    const code = target.code.trim().toUpperCase()
    const host = target.host?.trim()
    const local = !!host
    const initialName = name.trim().slice(0, 24)
    this.session = {
      ...defaultSession(),
      role: 'guest',
      phase: 'connecting',
      code,
      local,
      hostAddress: local ? host : undefined,
      port: local ? target.port : lanRoomPort,
    }
    this.notify()
    const rt = this.newRuntime('guest', local, initialName)
    rt.settledName = initialName

    const url = normalizeRelayUrl(relayUrl)
    if (!local && !url) {
      this.patch(rt, (current) => ({ ...current, phase: 'error', message: relayExplainer }))
      return
    }
    void this.guestLoop(rt, target, url)
  }

  // --------------------------------------------------------------- actions

  /** Host: push the current playback clock. Ignored when there is no film yet. */
  broadcast(snapshot: PlaybackSnapshot): void {
    const rt = this.runtime
    if (!rt) return
    if (rt.role !== 'host' || rt.leaving) return
    // A direct HTTPS source may have no infoHash; the stream URL is enough to identify it.
    if (!snapshot.infoHash && !snapshot.streamUrl) return
    this.sendHostFrame(rt, RoomWire.state(snapshot))
    this.patch(rt, (current) => ({
      ...current,
      lastState: { ...snapshot, at: snapshot.at !== 0 ? snapshot.at : this.now() },
    }))
  }

  /** Guest: ask the host for pause/play, or for a film. One ask at a time. */
  request(kind: string, payload?: MovieRequest): void {
    const rt = this.runtime
    if (!rt) return
    if (rt.role !== 'guest' || rt.leaving || !kind.trim()) return
    // No host in the room, no one to answer: an ask sent into a host-away wait is lost.
    if (this.session.phase !== 'live') return
    // Double taps and repeated asks while one is still pending would just stack up on the
    // host's screen; the pending ask is the answer to every tap until it is resolved, or until
    // it has clearly been lost.
    if (this.session.pendingRequest !== undefined && this.session.pendingRequest !== null) {
      if (this.now() - this.session.pendingSince < guestRequestTimeoutMs) return
      this.patch(rt, (current) => ({ ...current, pendingRequest: undefined, pendingSince: 0 }))
    }
    const rid = `c${++this.requestSeq}`
    if (rt.wire?.send(encodeFrame(RoomWire.request(rid, kind as RequestKind, payload))) === true) {
      this.patch(rt, (current) => ({
        ...current,
        pendingRequest: kind as RequestKind,
        pendingSince: this.now(),
      }))
    }
  }

  /** Drop a stale ask after the host stopped answering, so the next tap is not blocked. */
  clearPending(): void {
    const rt = this.runtime
    if (!rt || rt.role !== 'guest') return
    this.patch(rt, (current) => ({ ...current, pendingRequest: undefined, pendingSince: 0 }))
  }

  /** Host: answer a guest request so their screen stops waiting. */
  resolve(id: string, accepted: boolean, message?: string): void {
    const rt = this.runtime
    if (!rt || rt.role !== 'host' || rt.leaving) return
    const text = message?.slice(0, 160) || undefined
    this.sendHostFrame(rt, RoomWire.resolve(id, accepted, text))
    this.patch(rt, (current) => ({
      ...current,
      requests: current.requests.filter((request) => request.id !== id),
    }))
  }

  /** Host: remove a guest for the rest of the room's life. */
  kick(id: string): void {
    const rt = this.runtime
    if (!rt || rt.role !== 'host' || rt.leaving || !id.trim()) return
    this.sendHostFrame(rt, RoomWire.kick(id))
  }

  /** Leave the room. The instance stays usable for another host/join. */
  leave(): void {
    if (this.closed) return
    this.stopCurrentRoom(true)
  }

  /** Close the room and this instance. Later calls are no-ops. */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.stopCurrentRoom(true)
  }

  /** The host's clock extrapolated to now, in seconds, exactly as the Android player does. */
  targetPosition(snapshot: PlaybackSnapshot, now: number = this.now()): number {
    const rt = this.runtime
    const offset = rt && rt.role === 'guest' ? rt.clockOffsetMs : 0
    const elapsed = snapshot.playing ? Math.max(0, now + offset - snapshot.at) / 1000 : 0
    return Math.max(0, snapshot.position + elapsed)
  }

  // -------------------------------------------------------------- internals

  private now(): number {
    return this.clock()
  }

  private newRuntime(role: RoomRole, local: boolean, initialName: string): Runtime {
    const rt: Runtime = {
      role,
      local,
      initialName,
      settledName: '',
      leaving: false,
      finite: false,
      sawRoom: false,
      retries: 0,
      wire: null,
      retryStartedAt: 0,
      lastPongAt: 0,
      clockOffsetMs: 0,
      clockSamples: 0,
      lastSnapshotSeq: 0,
      coordinator: null,
      hostConnection: null,
      hostLoop: null,
      listener: null,
      stops: new Set(),
      stopped: false,
    }
    this.runtime = rt
    // An unanswered ask must not stay on the host's tray (or block the guest) forever.
    if (role === 'host') this.startRequestSweep(rt)
    return rt
  }

  private stopCurrentRoom(resetSession: boolean): void {
    const rt = this.runtime
    this.runtime = null
    if (rt) {
      rt.leaving = true
      if (rt.role === 'host' && rt.local) {
        rt.coordinator?.shutdown()
        // The listener is separate from the guest sockets: free the port now, but give the
        // coordinator's end frames their grace before the runtime goes away.
        rt.listener?.close()
        rt.listener = null
      }
      if (rt.role === 'host' && !rt.local) {
        // An explicit leave/close ends a held relay room for its guests too. The relay forwards
        // this frame without deleting the held room, so guests stop instead of waiting for a
        // host that is never coming back. Real disconnects do not take this path: they go
        // through relayAttempt and keep the reconnect window.
        try {
          rt.wire?.send(encodeFrame({ t: 'state', playing: false, end: true }))
        } catch {
          // The socket is already gone.
        }
      }
      rt.wire?.close()
      rt.hostLoop?.close()
      if (rt.role === 'host') {
        this.scheduler.schedule(closeGraceMs, () => this.closeRuntimeNow(rt))
      } else {
        this.closeRuntimeNow(rt)
      }
    }
    if (resetSession) {
      this.session = defaultSession()
      this.notify()
    }
  }

  private closeRuntimeNow(rt: Runtime): void {
    if (rt.stopped) return
    rt.stopped = true
    for (const stop of [...rt.stops]) {
      try {
        stop()
      } catch {
        // Teardown is best effort.
      }
    }
    rt.stops.clear()
    rt.listener?.close()
    rt.listener = null
    try {
      rt.wire?.close()
    } catch {
      // Already gone.
    }
    rt.wire = null
    rt.hostLoop?.close()
    rt.hostLoop = null
    rt.hostConnection = null
    rt.coordinator = null
  }

  private acceptPeer(
    rt: Runtime,
    peer: RoomTransport,
    receive: (handlers: RoomTransportHandlers) => void,
  ): void {
    if (rt.leaving || rt.stopped || !rt.coordinator) {
      try {
        peer.close()
      } catch {
        // Already gone.
      }
      return
    }

    let open = true
    let cancelHandshake = () => {}
    const closed = () => {
      if (!open) return
      open = false
      cancelHandshake()
      rt.stops.delete(close)
      connection.closed()
    }
    const close = () => {
      if (!open) return
      closed()
      peer.close()
    }
    const connection: RoomConnection = rt.coordinator.connect({
      send: (frame) => {
        if (!open) return false
        if (frame.t === 'room') cancelHandshake()
        return peer.send(encodeFrame(frame))
      },
      close,
      isOpen: () => open,
    })

    cancelHandshake = this.scheduler.schedule(5_000, close)
    rt.stops.add(close)
    receive({
      open: () => undefined,
      message: (text) => { if (open) connection.receive(text) },
      close: closed,
    })
  }

  // ------------------------------------------------------------- relay loops

  private async hostRelayLoop(rt: Runtime, relayUrl: string): Promise<void> {
    let fatal: string | undefined
    while (this.runtime === rt && !rt.leaving && !rt.finite && !rt.stopped) {
      this.patch(rt, (current) => ({
        ...current,
        phase: rt.retries === 0 ? 'connecting' : 'reconnecting',
      }))
      rt.sawRoom = false
      fatal = undefined
      const end = await this.relayAttempt(rt, relayUrl, () => {
        // Reuse the code this host already published: guests keep the link they were given
        // through a tunnel drop, a cell handoff or an app restart.
        const reuse = this.session.code.trim() || undefined
        return RoomWire.create(rt.initialName || undefined, reuse)
      })
      if (this.runtime !== rt || rt.leaving || rt.stopped || rt.finite || end.finite) return
      if (end.fatal !== undefined) fatal = end.fatal
      if (rt.sawRoom) {
        rt.retries = 0
        rt.retryStartedAt = 0
      } else {
        if (rt.retryStartedAt === 0) rt.retryStartedAt = this.now()
        if (this.now() - rt.retryStartedAt >= retryWindowMs) {
          this.patch(rt, (current) => ({
            ...current,
            phase: 'error',
            message: fatal ?? 'Lost the sync server. Your room is closed.',
          }))
          return
        }
      }
      rt.retries += 1
      await this.wait(rt, reconnectDelay(rt.retries))
    }
  }

  private async guestLoop(rt: Runtime, target: JoinTarget, relayUrl: string): Promise<void> {
    const code = target.code.trim().toUpperCase()
    const host = target.host?.trim()
    let fatal: string | undefined
    // A link can carry a LAN hint for a host that is no longer on that network. Try the hint
    // once; if the address is unreachable, fall back to the relay for the same code instead of
    // dead-ending on "not found".
    let useHint = !!host
    let relayTried = false

    while (this.runtime === rt && !rt.leaving && !rt.finite && !rt.stopped) {
      this.patch(rt, (current) => ({
        ...current,
        phase: rt.retries === 0 ? 'connecting' : 'reconnecting',
      }))
      rt.sawRoom = false
      fatal = undefined

      let end: AttemptEnd
      if (useHint) {
        end = await this.tcpGuestAttempt(rt, host!, target.port, code)
      } else {
        relayTried = true
        end = await this.relayAttempt(rt, relayUrl, () => {
          const name = rt.settledName || rt.initialName
          return RoomWire.join(code, name || undefined)
        })
      }
      if (this.runtime !== rt || rt.leaving || rt.stopped || rt.finite || end.finite) return
      if (useHint && end.unreachable && !relayTried) {
        // The hint is stale or the host is not on this Wi-Fi. Keep trying through the relay;
        // the room code is authoritative there.
        useHint = false
        rt.retries = 0
        this.patch(rt, (current) => ({ ...current, local: false, hostAddress: undefined }))
        continue
      }
      // A dropped connection also drops the ask: never show "waiting" forever.
      this.patch(rt, (current) => ({ ...current, pendingRequest: undefined, pendingSince: 0 }))
      if (end.fatal !== undefined) fatal = end.fatal
      if (rt.sawRoom) {
        rt.retries = 0
        rt.retryStartedAt = 0
      } else {
        if (rt.retryStartedAt === 0) rt.retryStartedAt = this.now()
        if (this.now() - rt.retryStartedAt >= retryWindowMs) {
          const message = fatal ?? (useHint
            ? `Could not stay connected to ${host}:${target.port}. Check that both devices are on the same Wi-Fi and the host still has the room open.`
            : 'Lost the room. The host may have closed it.')
          this.patch(rt, (current) => ({ ...current, phase: 'error', message }))
          return
        }
      }
      rt.retries += 1
      await this.wait(rt, reconnectDelay(rt.retries))
    }
  }

  private relayAttempt(
    rt: Runtime,
    url: string,
    hello: () => RoomFrame,
  ): Promise<AttemptEnd> {
    return new Promise<AttemptEnd>((resolve) => {
      let done = false
      let transport: RoomTransport | undefined
      let stopHeartbeat: (() => void) | undefined

      const finish = (end: AttemptEnd) => {
        if (done) return
        done = true
        stopHeartbeat?.()
        rt.stops.delete(stopAttempt)
        if (rt.wire === transport) rt.wire = null
        try {
          transport?.close()
        } catch {
          // Already gone.
        }
        resolve(end)
      }

      const stopAttempt = () => finish({ finite: rt.finite })
      rt.stops.add(stopAttempt)

      try {
        transport = this.transport.relay(url, {
          open: () => {
            if (done || rt.leaving) return
            const opened = transport
            if (!opened) return
            rt.wire = opened
            rt.lastPongAt = this.now()
            stopHeartbeat = this.startHeartbeat(rt, opened, () => finish({ finite: rt.finite }))
            opened.send(encodeFrame(hello()))
          },
          message: (text) => {
            if (done) return
            const frame = decodeFrame(text)
            if (frame) this.handleFrame(rt, frame)
          },
          close: (reason) => finish({ finite: rt.finite, fatal: reason }),
        })
      } catch {
        finish({ finite: false, fatal: 'That relay address is not a working WebSocket URL.' })
      }
    })
  }

  private tcpGuestAttempt(
    rt: Runtime,
    host: string,
    port: number,
    code: string,
  ): Promise<AttemptEnd> {
    return new Promise<AttemptEnd>((resolve) => {
      let done = false
      let opened = false
      let transport: RoomTransport | undefined
      let stopHeartbeat: (() => void) | undefined

      const finish = (end: AttemptEnd) => {
        if (done) return
        done = true
        stopHeartbeat?.()
        rt.stops.delete(stopAttempt)
        if (rt.wire === transport) rt.wire = null
        try {
          transport?.close()
        } catch {
          // Already gone.
        }
        resolve(end)
      }

      const unreachable = (): AttemptEnd => ({
        finite: false,
        fatal: `Could not reach the host at ${host}:${port}.`,
        unreachable: true,
      })

      const stopAttempt = () => finish({ finite: rt.finite })
      rt.stops.add(stopAttempt)

      try {
        transport = this.transport.connectLan(host, port, {
          open: () => {
            if (done || rt.leaving) return
            const connected = transport
            if (!connected) return
            opened = true
            rt.wire = connected
            rt.lastPongAt = this.now()
            const name = rt.settledName || rt.initialName
            connected.send(encodeFrame(RoomWire.join(code, name || undefined)))
            stopHeartbeat = this.startHeartbeat(rt, connected, () => finish({ finite: rt.finite }))
          },
          message: (text) => {
            if (done) return
            const frame = decodeFrame(text)
            if (frame) this.handleFrame(rt, frame)
          },
          close: (reason) => {
            finish(opened ? { finite: rt.finite, fatal: reason } : unreachable())
          },
        })
      } catch {
        finish(unreachable())
      }
    })
  }

  // ----------------------------------------------------------- frame handling

  private handleFrame(rt: Runtime, frame: RoomFrame): void {
    if (rt.leaving) return
    switch (frameString(frame, 't')) {
      case 'room':
        this.onRoom(rt, frame)
        break
      case 'roster':
        this.onRoster(rt, frame)
        break
      case 'state':
        if (rt.role === 'guest') this.applyState(rt, frame)
        break
      case 'guest-req':
        if (rt.role === 'host') this.onGuestRequest(rt, frame)
        break
      case 'req-result':
        if (rt.role === 'guest') this.onResult(rt, frame)
        break
      case 'kicked':
        this.onKicked(rt, frame)
        break
      case 'err':
        this.onError(rt, frame)
        break
      case 'pong':
        rt.lastPongAt = this.now()
        break
      case 'ping':
        rt.wire?.send(encodeFrame(RoomWire.pong()))
        break
      default:
        break
    }
  }

  private onRoom(rt: Runtime, frame: RoomFrame): void {
    rt.sawRoom = true
    const code = (frameString(frame, 'code') ?? '').toUpperCase()
    const selfName = frameString(frame, 'selfName')
    if (rt.role === 'guest' && selfName) rt.settledName = selfName

    this.patch(rt, (current) => ({
      ...current,
      phase: 'live',
      code: code || current.code,
      message: undefined,
      reason: undefined,
    }))
    if (rt.role === 'guest') {
      const state = frameFieldObject(frame, 'state')
      if (state) this.applyState(rt, state)
    }
  }

  private onRoster(rt: Runtime, frame: RoomFrame): void {
    const hostFrame = frameFieldObject(frame, 'host')
    if (!hostFrame || frameString(hostFrame, 'name') === undefined) return
    const host = readParticipant(hostFrame, 'host')
    const guestsFrame = Array.isArray(frame.guests) ? frame.guests : []
    const guests = guestsFrame.flatMap((value) => {
      const guest = frameObject(value)
      return guest ? [readParticipant(guest, '')] : []
    })
    this.patch(rt, (current) => {
      // A roster means the host is back in the room; clear the wait its drop put up.
      const waitingForHost = current.phase === 'reconnecting' && current.reason === 'host-away'
      return {
        ...current,
        participants: [host, ...guests],
        phase: waitingForHost ? 'live' : current.phase,
        message: waitingForHost ? undefined : current.message,
        reason: waitingForHost ? undefined : current.reason,
      }
    })
  }

  private applyState(rt: Runtime, frame: RoomFrame): void {
    const snapshot = readSnapshot(frame, this.now())
    if (snapshot.end) {
      rt.finite = true
      this.patch(rt, (current) => ({
        ...current,
        phase: 'ended',
        lastState: snapshot,
        message: 'The host ended the screening.',
      }))
      rt.wire?.close()
      return
    }
    const now = this.now()
    // A stored (or replayed) frame must not place a fresh guest on an old position. Before any
    // clock sample exists, only the raw stamp can tell.
    if (!snapshot.infoHash && !snapshot.streamUrl) return
    if (snapshot.playing && snapshot.at > 0 && rt.clockSamples === 0 && now - snapshot.at > staleSnapshotMs) return
    this.noteClock(rt, snapshot)
    if (snapshot.seq > 0) {
      if (snapshot.seq === 1) rt.lastSnapshotSeq = 0
      if (snapshot.seq < rt.lastSnapshotSeq) return
      rt.lastSnapshotSeq = snapshot.seq
    }
    this.patch(rt, (current) => {
      // State can only come from a host that is present; a wait for one is over.
      const waitingForHost = current.phase === 'reconnecting' && current.reason === 'host-away'
      return {
        ...current,
        lastState: snapshot,
        phase: waitingForHost ? 'live' : current.phase,
        message: waitingForHost ? undefined : current.message,
        reason: waitingForHost ? undefined : current.reason,
      }
    })
  }

  /**
   * The host and this machine do not share a clock. Each snapshot carries the host's send stamp,
   * so its distance from the local clock estimates the offset; an exponential average keeps a
   * single slow frame from shifting playback by seconds.
   */
  private noteClock(rt: Runtime, snapshot: PlaybackSnapshot): void {
    if (snapshot.at <= 0) return
    const sample = snapshot.at - this.now()
    rt.clockOffsetMs = rt.clockSamples === 0
      ? sample
      : Math.trunc(rt.clockOffsetMs * 0.8 + sample * 0.2)
    if (rt.clockSamples < 30) rt.clockSamples += 1
  }

  private onGuestRequest(rt: Runtime, frame: RoomFrame): void {
    const id = anyFrameString(frame, 'id')
    if (id === undefined) return
    const kind = frameString(frame, 'kind')
    if (kind === undefined) return
    const payloadFrame = frameFieldObject(frame, 'payload')
    const payload = payloadFrame ? readMovieRequest(payloadFrame) : undefined
    const request: GuestRequest = {
      id,
      kind: kind as RequestKind,
      payload,
      at: frameInteger(frame, 'at') ?? this.now(),
      name: frameString(frame, 'name') ?? '',
      receivedAt: this.now(),
    }
    this.patch(rt, (current) => {
      const duplicate = current.requests.some((existing) =>
        existing.id === id ||
        (existing.kind === request.kind &&
          existing.payload?.imdbId === request.payload?.imdbId &&
          this.now() - existing.receivedAt < duplicateWindowMs))
      if (duplicate) return current
      return { ...current, requests: [request, ...current.requests].slice(0, maxTray) }
    })
  }

  private onResult(rt: Runtime, frame: RoomFrame): void {
    const result: RequestResult = {
      rid: frameString(frame, 'rid'),
      ok: frameBoolean(frame, 'ok') ?? false,
      kind: (frameString(frame, 'kind') ?? '') as RequestKind,
      message: frameString(frame, 'message'),
      reason: frameString(frame, 'reason'),
    }
    this.patch(rt, (current) => ({
      ...current,
      lastResult: result,
      pendingRequest: undefined,
      pendingSince: 0,
    }))
  }

  private onKicked(rt: Runtime, frame: RoomFrame): void {
    rt.finite = true
    const message = frameString(frame, 'msg') ?? 'The host removed you from the room.'
    this.patch(rt, (current) => ({
      ...current,
      phase: 'ended',
      message,
      requests: [],
      pendingRequest: undefined,
      pendingSince: 0,
    }))
    rt.wire?.close()
  }

  private onError(rt: Runtime, frame: RoomFrame): void {
    const reason = frameString(frame, 'reason')
    const message = frameString(frame, 'msg')
    // The relay must say something when the host's socket blinks, but the room is still held:
    // ending the session here would throw away a screening that is about to resume.
    if (reason === 'host-away' && rt.role === 'guest') {
      this.patch(rt, (current) => ({
        ...current,
        phase: 'reconnecting',
        message: message ?? 'The host is reconnecting.',
        reason,
        pendingRequest: undefined,
        pendingSince: 0,
        participants: current.participants.map((participant) =>
          participant.id === 'host' ? { ...participant, connected: false } : participant),
      }))
      return
    }
    rt.finite = true
    const fallback = rt.role === 'guest' ? 'Could not join that room.' : 'Could not start the room.'
    this.patch(rt, (current) => ({
      ...current,
      phase: 'error',
      message: message ?? fallback,
      reason,
    }))
    rt.wire?.close()
  }

  private sendHostFrame(rt: Runtime, frame: RoomFrame): void {
    if (rt.leaving) return
    if (rt.local) {
      rt.hostConnection?.receive(encodeFrame(frame))
    } else {
      rt.wire?.send(encodeFrame(frame))
    }
  }

  private patch(rt: Runtime, block: (session: RoomSession) => RoomSession): void {
    if (this.closed || this.runtime !== rt || rt.leaving) return
    this.session = block(this.session)
    this.notify()
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        // A subscriber must not break the room's own state updates.
      }
    }
  }

  /**
   * Host side of the ask timeout: after `guestRequestTimeoutMs` the tray entry goes away and the
   * guest gets a refusal, so their "waiting" row and next tap are released at the same time.
   */
  private startRequestSweep(rt: Runtime): void {
    const tick = () => {
      if (rt.leaving || rt.stopped) return
      const now = this.now()
      const open = this.session.requests.filter((request) => requestIsExpired(request, now))
      if (open.length) {
        const ids = new Set(open.map((request) => request.id))
        for (const request of open) {
          this.sendHostFrame(rt, RoomWire.resolve(request.id, false, "The host didn't answer in time."))
        }
        this.patch(rt, (current) => ({
          ...current,
          requests: current.requests.filter((request) => !ids.has(request.id)),
        }))
      }
      this.scheduleStop(rt, sweepIntervalMs, tick)
    }
    this.scheduleStop(rt, sweepIntervalMs, tick)
  }

  private scheduleStop(rt: Runtime, delayMs: number, task: () => void): void {
    let cancelled = false
    const holder: { cancel?: () => void } = {}
    const stop = () => {
      if (cancelled) return
      cancelled = true
      holder.cancel?.()
    }
    holder.cancel = this.scheduler.schedule(delayMs, () => {
      if (cancelled) return
      cancelled = true
      rt.stops.delete(stop)
      task()
    })
    rt.stops.add(stop)
  }

  private wait(rt: Runtime, delayMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false
      const holder: { cancel?: () => void } = {}
      const stop = () => {
        holder.cancel?.()
        settle()
      }
      const settle = () => {
        if (settled) return
        settled = true
        rt.stops.delete(stop)
        resolve()
      }
      holder.cancel = this.scheduler.schedule(delayMs, () => {
        rt.stops.delete(stop)
        settle()
      })
      rt.stops.add(stop)
    })
  }

  /** Returns a stop function: the heartbeat sends pings and finishes the attempt when deaf. */
  private startHeartbeat(
    rt: Runtime,
    transport: RoomTransport,
    onDead: () => void,
  ): () => void {
    let stopped = false
    let cancelTimer: (() => void) | undefined
    const stop = () => {
      if (stopped) return
      stopped = true
      cancelTimer?.()
      rt.stops.delete(stop)
    }
    const tick = () => {
      if (stopped || rt.leaving || rt.stopped) return
      const now = this.now()
      if (rt.lastPongAt > 0 && now - rt.lastPongAt > watchdogMs) {
        // A half-open socket (cell handoff, tunnel drop) never reports a failure; no pong for
        // this long means it is dead.
        try {
          transport.close()
        } catch {
          // Already gone.
        }
        stop()
        onDead()
        return
      }
      try {
        transport.send(encodeFrame(RoomWire.ping()))
      } catch {
        // The transport's close callback owns recovery.
      }
      cancelTimer = this.scheduler.schedule(heartbeatMs, tick)
    }
    cancelTimer = this.scheduler.schedule(heartbeatMs, tick)
    rt.stops.add(stop)
    return stop
  }
}

function isAddressInUse(error: unknown): boolean {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code
    if (code === 'EADDRINUSE') return true
  }
  const message = error instanceof Error ? error.message : String(error)
  return /in use|eaddrinuse/i.test(message)
}
