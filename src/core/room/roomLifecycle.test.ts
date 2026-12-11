import { expect, test } from 'vitest'
import { RoomCoordinator } from './roomCoordinator'
import type { RoomConnection, RoomPeer } from './roomCoordinator'
import { frameBoolean, frameInteger, frameObject, frameString } from './roomProtocol'
import type { RoomFrame } from './roomProtocol'

/** Deterministic scheduler/clock so the coordinator's grace and close timers can be stepped. */
class FakeTime {
  now = 1_000_000
  readonly scheduler = new FakeScheduler(this)

  advanceBy(millis: number): void {
    const target = this.now + millis
    this.scheduler.advanceTo(target)
    this.now = Math.max(this.now, target)
  }
}

class FakeScheduler {
  private readonly tasks: { due: number; block: () => void; cancelled: boolean }[] = []

  constructor(private readonly time: FakeTime) {}

  schedule(delayMillis: number, block: () => void): () => void {
    const task = { due: this.time.now + delayMillis, block, cancelled: false }
    this.tasks.push(task)
    return () => {
      task.cancelled = true
    }
  }

  advanceTo(target: number): void {
    while (true) {
      let next: (typeof this.tasks)[number] | undefined
      for (const task of this.tasks) {
        if (!task.cancelled && task.due <= target && (!next || task.due < next.due)) next = task
      }
      if (!next) break
      this.tasks.splice(this.tasks.indexOf(next), 1)
      next.block()
    }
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
    return this.frames.filter((frame) => frameString(frame, 't') === type)
  }

  last(type: string): RoomFrame | undefined {
    for (let index = this.frames.length - 1; index >= 0; index -= 1) {
      const frame = this.frames[index]
      if (frameString(frame, 't') === type) return frame
    }
    return undefined
  }
}

function guestsField(roster: RoomFrame): RoomFrame[] {
  const guests = roster['guests']
  if (!Array.isArray(guests)) return []
  return guests.flatMap((guest) => {
    const frame = frameObject(guest)
    return frame ? [frame] : []
  })
}

class CoordinatorFixture {
  readonly time = new FakeTime()
  private readonly codeQueue: string[]
  readonly coordinator: RoomCoordinator
  readonly host = new FakePeer()
  readonly hostConnection: RoomConnection

  constructor(codes: string[] = ['ABC123']) {
    this.codeQueue = [...codes]
    this.coordinator = new RoomCoordinator({
      now: () => this.time.now,
      schedule: (delayMillis, action) => this.time.scheduler.schedule(delayMillis, action),
      generateCode: () => {
        if (this.codeQueue.length > 1) return this.codeQueue.shift()!
        return this.codeQueue[0]
      },
    })
    this.hostConnection = this.coordinator.connect(this.host)
  }

  create(name = 'Ada'): string {
    this.hostConnection.receive(`{"t":"create","name":"${name}"}`)
    return frameString(this.host.last('room')!, 'code')!
  }

  guest(name = 'Bo', code = 'ABC123'): [FakePeer, RoomConnection] {
    const peer = new FakePeer()
    const connection = this.coordinator.connect(peer)
    connection.receive(`{"t":"join","code":"${code}","name":"${name}"}`)
    return [peer, connection]
  }

  joinRaw(peer: FakePeer, code: string, name: string | null): RoomConnection {
    const connection = this.coordinator.connect(peer)
    const nameJson = name === null ? '' : `,"name":"${name}"`
    connection.receive(`{"t":"join","code":"${code}"${nameJson}}`)
    return connection
  }
}

test('kickBansAndClosesTheSocket', () => {
  const fixture = new CoordinatorFixture()
  fixture.create('Ada')
  const [guest] = fixture.guest('Bo')
  const id = frameString(guest.last('room')!, 'selfId')!

  fixture.hostConnection.receive(`{"t":"kick","id":"${id}"}`)

  expect(frameString(guest.last('kicked')!, 'msg')).toBe('The host removed you from the room.')
  expect(guestsField(fixture.host.last('roster')!)).toHaveLength(0)
  expect(guest.closeCount).toBe(0)

  fixture.time.advanceBy(29)
  expect(guest.closeCount).toBe(0)
  fixture.time.advanceBy(1)
  expect(guest.closeCount).toBe(1)

  const banned = new FakePeer()
  fixture.joinRaw(banned, 'ABC123', 'Bo')
  expect(banned.last('kicked')).toBeDefined()
  fixture.time.advanceBy(30)
  expect(banned.open).toBe(false)
})

test('droppedGuestStaysForThirtySecondsThenLeaves', () => {
  const fixture = new CoordinatorFixture()
  fixture.create('Ada')
  const [, guestConnection] = fixture.guest('Bo')

  guestConnection.closed()
  const roster = fixture.host.last('roster')!
  expect(guestsField(roster)).toHaveLength(1)
  expect(frameBoolean(guestsField(roster)[0], 'connected')).toBe(false)

  fixture.time.advanceBy(29_999)
  expect(guestsField(fixture.host.last('roster')!)).toHaveLength(1)

  fixture.time.advanceBy(1)
  expect(guestsField(fixture.host.last('roster')!)).toHaveLength(0)
})

test('rejoinDuringGraceReusesTheRowAndCancelsRemoval', () => {
  const fixture = new CoordinatorFixture()
  fixture.create('Ada')
  const [, guestConnection] = fixture.guest('Bo')
  guestConnection.closed()

  const [returning] = fixture.guest('Bo')
  expect(frameString(returning.last('room')!, 'selfId')).toBe('g1')

  fixture.time.advanceBy(30_000)
  const roster = fixture.host.last('roster')!
  expect(guestsField(roster)).toHaveLength(1)
  expect(frameBoolean(guestsField(roster)[0], 'connected')).toBe(true)
})

test('rejoinWhileStillConnectedCreatesANewRow', () => {
  const fixture = new CoordinatorFixture()
  fixture.create('Ada')
  fixture.guest('Bo')
  const [sameName] = fixture.guest('Bo')

  expect(frameString(sameName.last('room')!, 'selfId')).toBe('g2')
  expect(guestsField(fixture.host.last('roster')!)).toHaveLength(2)
})

test('capacityIsEightAndReconnectingRowsStillCount', () => {
  const fixture = new CoordinatorFixture()
  fixture.create('Ada')
  const connections: RoomConnection[] = []
  for (let index = 0; index < 8; index += 1) {
    const [, connection] = fixture.guest(`G${index}`)
    connections.push(connection)
  }
  expect(guestsField(fixture.host.last('roster')!)).toHaveLength(8)

  const ninth = new FakePeer()
  fixture.joinRaw(ninth, 'ABC123', 'Ninth')
  expect(frameString(ninth.last('err')!, 'msg')).toBe('This room is full.')

  connections[7].closed()
  const stillFull = new FakePeer()
  fixture.joinRaw(stillFull, 'ABC123', 'Ninth')
  expect(frameString(stillFull.last('err')!, 'msg')).toBe('This room is full.')

  fixture.time.advanceBy(30_000)
  const accepted = new FakePeer()
  fixture.joinRaw(accepted, 'ABC123', 'Ninth')
  expect(accepted.last('room')).toBeDefined()
})

test('hostCloseSendsEndThenDropsSocketsAndRoom', () => {
  const fixture = new CoordinatorFixture()
  fixture.create('Ada')
  const [guestA] = fixture.guest('A')
  const [guestB] = fixture.guest('B')

  fixture.hostConnection.closed()

  for (const guest of [guestA, guestB]) {
    const end = guest.last('state')!
    expect(frameBoolean(end, 'end')).toBe(true)
    expect(frameBoolean(end, 'playing')).toBe(false)
    expect(frameInteger(end, 'at')).toBe(fixture.time.now)
  }

  fixture.time.advanceBy(30)
  expect(guestA.closeCount).toBe(1)
  expect(guestB.closeCount).toBe(1)

  const late = new FakePeer()
  fixture.joinRaw(late, 'ABC123', 'Late')
  expect(frameString(late.last('err')!, 'msg')).toBe('That room is not open on this address.')
})

test('namesAreCleanedAndBounded', () => {
  const fixture = new CoordinatorFixture()
  fixture.create('Ada')
  const control = new FakePeer()
  fixture.joinRaw(control, 'ABC123', 'A\\u0001da')
  expect(frameString(control.last('room')!, 'selfName')).toBe('Ada')

  const long = new FakePeer()
  fixture.joinRaw(long, 'ABC123', 'x'.repeat(40))
  expect(frameString(long.last('room')!, 'selfName')).toHaveLength(24)
})

test('unnamedGuestsGetNumberedDefaultNames', () => {
  const fixture = new CoordinatorFixture()
  fixture.create()
  const first = new FakePeer()
  const second = new FakePeer()
  fixture.joinRaw(first, 'ABC123', null)
  fixture.joinRaw(second, 'ABC123', null)

  expect(frameString(first.last('room')!, 'selfName')).toBe('Guest 1')
  expect(frameString(second.last('room')!, 'selfName')).toBe('Guest 2')
  expect(first.last('err')).toBeUndefined()
})

test('codeCollisionsAreRetried', () => {
  const fixture = new CoordinatorFixture(['AAA111', 'AAA111', 'BBB222'])
  fixture.create('First')

  const secondHost = new FakePeer()
  const secondConnection = fixture.coordinator.connect(secondHost)
  secondConnection.receive('{"t":"create","name":"Second"}')

  expect(frameString(secondHost.last('room')!, 'code')).toBe('BBB222')
  expect(frameString(fixture.host.last('room')!, 'code')).toBe('AAA111')
})

test('shutdownEndsRoomsAndIsIdempotent', () => {
  const fixture = new CoordinatorFixture()
  fixture.create()
  const [guest] = fixture.guest('Bo')

  fixture.coordinator.shutdown()
  expect(frameBoolean(guest.last('state')!, 'end')).toBe(true)

  fixture.time.advanceBy(30)
  expect(guest.closeCount).toBe(1)
  fixture.coordinator.shutdown()
  expect(guest.closeCount).toBe(1)
})
