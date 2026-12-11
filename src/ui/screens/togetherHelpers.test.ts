import { describe, expect, it } from 'vitest'
import type { Participant, RoomSession } from '../../core/room/roomModels'
import { randomRoomName, roomNamePool, roomOutcomeDetail, roomOutcomeTitle, rosterStatus } from './togetherHelpers'

function participant(partial: Partial<Participant>): Participant {
  return { id: 'g1', name: 'Guest', joinedAt: 0, connected: true, self: false, ...partial }
}

function session(partial: Partial<RoomSession>): RoomSession {
  return {
    phase: 'error',
    code: '',
    local: true,
    port: 8987,
    participants: [],
    requests: [],
    pendingSince: 0,
    ...partial,
  }
}

describe('randomRoomName', () => {
  it('rolls a name from the Android pool', () => {
    const name = randomRoomName('')
    expect(roomNamePool).toContain(name)
  })

  it('never repeats the current name, ignoring case', () => {
    expect(randomRoomName('Nova', () => 0)).toBe('Pixel')
    expect(randomRoomName('pixel', () => 0)).toBe('Nova')
    for (let attempt = 0; attempt < 50; attempt += 1) {
      expect(randomRoomName('Luna').toLowerCase()).not.toBe('luna')
    }
  })

  it('stays inside the pool even when random returns an edge value', () => {
    expect(roomNamePool).toContain(randomRoomName('', () => 0))
    expect(roomNamePool).toContain(randomRoomName('', () => 1))
    expect(roomNamePool).toContain(randomRoomName('', () => 0.999_999))
  })
})

describe('rosterStatus', () => {
  it('names the host and the reader before connection state', () => {
    expect(rosterStatus(participant({ self: true, id: 'host' }), true)).toBe('You (host)')
    expect(rosterStatus(participant({ self: true }), false)).toBe('You')
    expect(rosterStatus(participant({ self: true, connected: false }), false)).toBe('You')
  })

  it('marks a dropped guest before their role', () => {
    expect(rosterStatus(participant({ connected: false }), true)).toBe('Reconnecting…')
    expect(rosterStatus(participant({ id: 'host', connected: false }), false)).toBe('Reconnecting…')
  })

  it('distinguishes the host from guests', () => {
    expect(rosterStatus(participant({ id: 'host' }), false)).toBe('Host')
    expect(rosterStatus(participant({ id: 'g2' }), true)).toBe('Guest')
  })
})

describe('roomOutcomeTitle', () => {
  it('names the end of a room and a removal differently', () => {
    expect(roomOutcomeTitle(session({ phase: 'ended' }))).toBe('The room ended')
    expect(roomOutcomeTitle(session({ phase: 'ended', message: 'The host removed you from the room.' })))
      .toBe('You were removed')
    expect(roomOutcomeTitle(session({ phase: 'error', message: 'You were kicked' }))).toBe('You were removed')
  })

  it('maps relay reasons to plain language', () => {
    expect(roomOutcomeTitle(session({ reason: 'not-found' }))).toBe("Room isn't active")
    expect(roomOutcomeTitle(session({ message: "That room isn't active right now." }))).toBe("Room isn't active")
    expect(roomOutcomeTitle(session({ reason: 'full' }))).toBe('Room is full')
    expect(roomOutcomeTitle(session({ reason: 'host-away' }))).toBe('The host is reconnecting')
    expect(roomOutcomeTitle(session({ message: 'Could not stay connected to 192.168.1.12:8987.' })))
      .toBe("Can't reach the host")
    expect(roomOutcomeTitle(session({ message: 'Lost the sync server.' }))).toBe("Can't reach the relay")
  })

  it('falls back to a connection interruption', () => {
    expect(roomOutcomeTitle(session({}))).toBe('Connection interrupted')
  })
})

describe('roomOutcomeDetail', () => {
  it('explains the end of a room and a removal', () => {
    expect(roomOutcomeDetail(session({ phase: 'ended' }))).toBe('The host ended the screening.')
    expect(roomOutcomeDetail(session({ phase: 'ended', message: 'The host removed you.' })))
      .toBe("The host removed you, so you can't rejoin this room.")
  })

  it('names the code that is not active', () => {
    expect(roomOutcomeDetail(session({ code: 'BAD123', reason: 'not-found' })))
      .toBe("Room BAD123 isn't active right now. Ask the host for a new link.")
    expect(roomOutcomeDetail(session({ reason: 'not-found' })))
      .toBe("Room that room isn't active right now. Ask the host for a new link.")
  })

  it('explains a full room and a host wait', () => {
    expect(roomOutcomeDetail(session({ reason: 'full' })))
      .toBe('The room already has eight guests. Ask the host to make room.')
    expect(roomOutcomeDetail(session({ reason: 'host-away' })))
      .toBe('The host is reconnecting. Try again in a moment.')
    expect(roomOutcomeDetail(session({ message: 'Reconnecting…' })))
      .toBe('The host is reconnecting. Try again in a moment.')
  })

  it('explains Wi-Fi and relay failures', () => {
    expect(roomOutcomeDetail(session({ message: 'Make sure both devices are on the same Wi-Fi.' })))
      .toBe("Make sure you're on the host's Wi-Fi and the room is still open.")
    expect(roomOutcomeDetail(session({ message: 'Lost the sync server.' })))
      .toBe('Check your connection and try again.')
    expect(roomOutcomeDetail(session({}))).toBe('Check your connection and try again.')
  })

  it('keeps a specific message as the last resort', () => {
    expect(roomOutcomeDetail(session({ message: 'The host closed the laptop lid.' })))
      .toBe('The host closed the laptop lid.')
  })
})
