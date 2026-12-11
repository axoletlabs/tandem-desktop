import { expect, test } from 'vitest'
import { frameBoolean, frameInteger, frameNumber, frameObject, frameString } from './roomProtocol'
import type { RoomFrame } from './roomProtocol'
import { RoomCoordinator } from './roomCoordinator'
import type { RoomConnection, RoomPeer } from './roomCoordinator'

/** Deterministic scheduler/clock so the coordinator's grace and close timers can be stepped. */
class FakeTime {
  now: number
  readonly scheduler: FakeScheduler

  constructor(start = 1_000_000) {
    this.now = start
    this.scheduler = new FakeScheduler(this)
  }

  advanceBy(millis: number): void {
    const target = this.now + millis
    this.scheduler.advanceTo(target)
    this.now = Math.max(this.now, target)
  }
}

interface FakeTask {
  due: number
  action: () => void
  cancelled: boolean
}

class FakeScheduler {
  private readonly tasks: FakeTask[] = []
  private readonly time: FakeTime

  constructor(time: FakeTime) {
    this.time = time
  }

  schedule(delayMs: number, action: () => void): () => void {
    const task: FakeTask = { due: this.time.now + delayMs, action, cancelled: false }
    this.tasks.push(task)
    return () => {
      task.cancelled = true
    }
  }

  advanceTo(target: number): void {
    for (;;) {
      let next: FakeTask | undefined
      for (const task of this.tasks) {
        if (!task.cancelled && task.due <= target && (!next || task.due < next.due)) next = task
      }
      if (!next) break
      this.tasks.splice(this.tasks.indexOf(next), 1)
      next.action()
    }
  }

  get pending(): number {
    return this.tasks.filter((task) => !task.cancelled).length
  }
}

class FakePeer implements RoomPeer {
  readonly frames: RoomFrame[] = []
  open = true
  closeCount = 0

  send(frame: RoomFrame): boolean {
    if (!this.open) return false
    this.frames.push(frame)
    return true
  }

  close(): void {
    this.open = false
    this.closeCount += 1
  }

  isOpen(): boolean {
    return this.open
  }

  ofType(type: string): RoomFrame[] {
    return this.frames.filter((frame) => frame['t'] === type)
  }

  last(type: string): RoomFrame | undefined {
    for (let index = this.frames.length - 1; index >= 0; index -= 1) {
      const frame = this.frames[index]
      if (frame['t'] === type) return frame
    }
    return undefined
  }

  clear(): void {
    this.frames.length = 0
  }
}

function requireFrame(frame: RoomFrame | null | undefined, what: string): RoomFrame {
  if (!frame) throw new Error(`missing ${what}`)
  return frame
}

function hostField(roster: RoomFrame): RoomFrame {
  return requireFrame(frameObject(roster['host']), 'host')
}

function guestsField(roster: RoomFrame): RoomFrame[] {
  const guests = roster['guests']
  if (!Array.isArray(guests)) throw new Error('missing guests')
  return guests.flatMap((guest) => {
    const object = frameObject(guest)
    return object ? [object] : []
  })
}

class CoordinatorFixture {
  readonly time = new FakeTime()
  readonly host = new FakePeer()
  readonly coordinator: RoomCoordinator
  readonly hostConnection: RoomConnection
  private readonly codes: string[]
  private codeIndex = 0

  constructor(codes: string[] = ['ABC123']) {
    this.codes = codes
    this.coordinator = new RoomCoordinator({
      now: () => this.time.now,
      schedule: (delayMs, action) => this.time.scheduler.schedule(delayMs, action),
      generateCode: () => {
        const code = this.codes[this.codeIndex] ?? 'ABC123'
        if (this.codeIndex < this.codes.length - 1) this.codeIndex += 1
        return code
      },
    })
    this.hostConnection = this.coordinator.connect(this.host)
  }

  create(name = 'Ada'): string {
    this.hostConnection.receive(JSON.stringify({ t: 'create', name }))
    const code = frameString(requireFrame(this.host.last('room'), 'room'), 'code')
    if (!code) throw new Error('missing code')
    return code
  }

  guest(name = 'Bo', code = 'ABC123'): [FakePeer, RoomConnection] {
    const peer = new FakePeer()
    const connection = this.coordinator.connect(peer)
    connection.receive(JSON.stringify({ t: 'join', code, name }))
    return [peer, connection]
  }

  joinRaw(peer: FakePeer, code: string, name: string | null): RoomConnection {
    const connection = this.coordinator.connect(peer)
    const frame: RoomFrame = { t: 'join', code }
    if (name !== null) frame['name'] = name
    connection.receive(JSON.stringify(frame))
    return connection
  }
}

test('create announces room and self roster', () => {
  const fixture = new CoordinatorFixture()
  const code = fixture.create('Ada')

  expect(code).toBe('ABC123')
  const roster = requireFrame(fixture.host.last('roster'), 'roster')
  expect(frameString(hostField(roster), 'name')).toBe('Ada')
  expect(frameString(hostField(roster), 'id')).toBe('host')
  expect(frameBoolean(hostField(roster), 'self')).toBe(true)
  expect(guestsField(roster)).toHaveLength(0)
})

test('blank host name falls back to host', () => {
  const fixture = new CoordinatorFixture()
  fixture.hostConnection.receive('{"t":"create"}')
  expect(fixture.host.last('room')).toBeDefined()
  const roster = requireFrame(fixture.host.last('roster'), 'roster')
  expect(frameString(hostField(roster), 'name')).toBe('Host')
})

test('guest join walks roster and marks self', () => {
  const fixture = new CoordinatorFixture()
  fixture.create('Ada')
  const [guest] = fixture.guest('Bo')

  const room = requireFrame(guest.last('room'), 'room')
  expect(frameString(room, 'code')).toBe('ABC123')
  expect(frameString(room, 'selfName')).toBe('Bo')
  expect(frameString(room, 'selfId')).toBe('g1')
  expect(room['state']).toBeUndefined()

  const hostRoster = requireFrame(fixture.host.last('roster'), 'roster')
  expect(guestsField(hostRoster)).toHaveLength(1)
  expect(frameBoolean(guestsField(hostRoster)[0], 'self')).not.toBe(true)

  const guestRoster = requireFrame(guest.last('roster'), 'roster')
  expect(frameBoolean(guestsField(guestRoster)[0], 'self')).toBe(true)
})

test('unknown room gets an error', () => {
  const fixture = new CoordinatorFixture()
  fixture.create()
  const peer = new FakePeer()
  fixture.joinRaw(peer, 'ZZZ999', 'Bo')
  expect(frameString(requireFrame(peer.last('err'), 'err'), 'msg')).toBe('That room is not open on this address.')
})

test('initial state is replayed to late guest', () => {
  const fixture = new CoordinatorFixture()
  fixture.create('Ada')
  fixture.hostConnection.receive(
    '{"t":"state","infoHash":"abc","fileIdx":2,"title":"Film","playing":true,"position":12.5}',
  )
  const [guest] = fixture.guest('Bo')
  const state = requireFrame(frameObject(requireFrame(guest.last('room'), 'room')['state']), 'state')
  expect(frameString(state, 'infoHash')).toBe('abc')
  expect(frameInteger(state, 'fileIdx')).toBe(2)
  expect(frameNumber(state, 'position')).toBe(12.5)
  expect(frameInteger(state, 'at')).toBe(fixture.time.now)
})

test('state reaches every guest and is stamped', () => {
  const fixture = new CoordinatorFixture()
  fixture.create()
  const [guestA] = fixture.guest('A')
  const [guestB] = fixture.guest('B')
  fixture.host.clear()
  fixture.time.advanceBy(500)

  fixture.hostConnection.receive(
    '{"t":"state","infoHash":"abc","fileIdx":0,"title":"Film","playing":false,"position":3}',
  )

  const sent = requireFrame(guestA.last('state'), 'state')
  expect(frameString(sent, 'infoHash')).toBe('abc')
  expect(frameInteger(sent, 'at')).toBe(fixture.time.now)
  expect(guestB.last('state')).toBeDefined()
  expect(fixture.host.ofType('state')).toHaveLength(0)
})

test('guest cannot broadcast state', () => {
  const fixture = new CoordinatorFixture()
  fixture.create()
  const [guestA, guestAConnection] = fixture.guest('A')
  const [guestB] = fixture.guest('B')
  guestA.clear()
  guestB.clear()

  guestAConnection.receive(
    '{"t":"state","infoHash":"evil","fileIdx":0,"title":"Fake","playing":true,"position":0}',
  )

  expect(guestA.ofType('state')).toHaveLength(0)
  expect(guestB.ofType('state')).toHaveLength(0)
  expect(frameObject(requireFrame(fixture.host.last('room'), 'room')['state'])).toBeNull()
})

test('request tray resolve and result', () => {
  const fixture = new CoordinatorFixture()
  fixture.create('Ada')
  const [guest, connection] = fixture.guest('Bo')
  guest.clear()

  connection.receive('{"t":"req","rid":"c1","kind":"pause"}')
  const tray = requireFrame(fixture.host.last('guest-req'), 'guest-req')
  expect(frameString(tray, 'id')).toBe('r1')
  expect(frameString(tray, 'kind')).toBe('pause')
  // The coordinator does not echo the client tag to the host frame.
  expect(frameString(tray, 'rid')).toBeUndefined()

  fixture.hostConnection.receive('{"t":"resolve","id":"r1","ok":true,"message":"Done"}')
  const result = requireFrame(guest.last('req-result'), 'req-result')
  expect(frameString(result, 'id')).toBe('r1')
  expect(frameString(result, 'rid')).toBe('c1')
  expect(frameBoolean(result, 'ok')).toBe(true)
  expect(frameString(result, 'message')).toBe('Done')
  expect(frameString(result, 'kind')).toBe('pause')
})

test('request rate limit is per guest connection', () => {
  const fixture = new CoordinatorFixture()
  fixture.create()
  const [guest, connection] = fixture.guest('Bo')

  connection.receive('{"t":"req","rid":"c1","kind":"play"}')
  connection.receive('{"t":"req","rid":"c2","kind":"play"}')

  const denied = requireFrame(guest.last('req-result'), 'req-result')
  expect(frameString(denied, 'reason')).toBe('rate')
  expect(frameBoolean(denied, 'ok')).toBe(false)
  expect(frameString(denied, 'rid')).toBe('c2')

  fixture.time.advanceBy(4_999)
  connection.receive('{"t":"req","rid":"c3","kind":"play"}')
  expect(frameString(requireFrame(guest.last('req-result'), 'req-result'), 'reason')).toBe('rate')

  fixture.time.advanceBy(1)
  connection.receive('{"t":"req","rid":"c4","kind":"play"}')
  expect(fixture.host.ofType('guest-req')).toHaveLength(2)
})

test('movie payload is scrubbed and invalid is rejected', () => {
  const fixture = new CoordinatorFixture()
  fixture.create()
  const [guest, connection] = fixture.guest('Bo')

  connection.receive('{"t":"req","rid":"c1","kind":"movie","payload":{"imdbId":"bad","title":"Nope"}}')
  expect(frameString(requireFrame(guest.last('req-result'), 'req-result'), 'reason')).toBe('bad')

  fixture.time.advanceBy(5_000)
  connection.receive(
    '{"t":"req","rid":"c2","kind":"movie","payload":{"imdbId":"tt0111161","title":"Shawshank","poster":"p","query":"q","junk":"drop"}}',
  )
  const tray = requireFrame(fixture.host.last('guest-req'), 'guest-req')
  const payload = requireFrame(frameObject(tray['payload']), 'payload')
  expect(frameString(payload, 'imdbId')).toBe('tt0111161')
  expect(frameString(payload, 'title')).toBe('Shawshank')
  expect(frameString(payload, 'poster')).toBe('p')
  expect(frameString(payload, 'query')).toBe('q')
  expect(payload['junk']).toBeUndefined()
})

test('pause and play drop their payload', () => {
  const fixture = new CoordinatorFixture()
  fixture.create()
  const [, connection] = fixture.guest('Bo')

  connection.receive('{"t":"req","rid":"c1","kind":"play","payload":{"imdbId":"tt0111161"}}')
  const tray = requireFrame(fixture.host.last('guest-req'), 'guest-req')
  expect(tray['payload']).toBeUndefined()
})

test('full tray answers busy', () => {
  const fixture = new CoordinatorFixture()
  fixture.create()
  const [guest, connection] = fixture.guest('Bo')

  for (let index = 0; index < 12; index += 1) {
    connection.receive(`{"t":"req","rid":"c${index}","kind":"pause"}`)
    fixture.time.advanceBy(5_000)
  }
  expect(fixture.host.ofType('guest-req')).toHaveLength(12)

  connection.receive('{"t":"req","rid":"c99","kind":"pause"}')
  const denied = requireFrame(guest.last('req-result'), 'req-result')
  expect(frameString(denied, 'reason')).toBe('busy')
  expect(frameString(denied, 'rid')).toBe('c99')
})

test('unknown kind is ignored', () => {
  const fixture = new CoordinatorFixture()
  fixture.create()
  const [guest, connection] = fixture.guest('Bo')
  guest.clear()
  connection.receive('{"t":"req","rid":"c1","kind":"explode"}')
  expect(guest.frames).toHaveLength(0)
  expect(fixture.host.ofType('guest-req')).toHaveLength(0)
})

test('ping is answered', () => {
  const fixture = new CoordinatorFixture()
  fixture.create()
  const [guest, connection] = fixture.guest('Bo')
  connection.receive('{"t":"ping"}')
  expect(guest.last('pong')).toBeDefined()
})

test('malformed and non-object frames are ignored', () => {
  const fixture = new CoordinatorFixture()
  fixture.create()
  const [guest, connection] = fixture.guest('Bo')
  guest.clear()
  connection.receive('not json')
  connection.receive('[1,2,3]')
  connection.receive('{"t":"nope"}')
  expect(guest.frames).toHaveLength(0)
})
