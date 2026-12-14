import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import type { RoomSession } from '../../core/room/roomModels'
import type { WatchRoom } from '../../core/room/watchRoom'
import { Together } from './Together'

vi.mock('../../native', () => ({
  native: {
    preferences: { get: () => null, set: () => {} },
    supportsLanRooms: false,
  },
}))

const idleSession: RoomSession = {
  phase: 'idle',
  code: '',
  local: false,
  port: 8987,
  participants: [],
  requests: [],
  pendingSince: 0,
}

const dummyRoom = {} as WatchRoom

describe('Together web guest-only mode', () => {
  test('omits Host a room and shows join flow with prefilled invite code when canHost is false', () => {
    const html = renderToStaticMarkup(
      <Together
        room={dummyRoom}
        session={idleSession}
        supportsLan={false}
        canHost={false}
        invite={{ link: 'ABC123', nonce: 1 }}
        onScreening={() => {}}
        onWatchScreening={() => {}}
        onRequestTitle={() => {}}
      />,
    )

    expect(html).toContain('Join a room')
    expect(html).toContain('ABC123')
    expect(html).toContain('Hosting a room needs Tandem for Windows or Android.')
    expect(html).not.toContain('Host a room')
    expect(html).not.toContain('Start room')
  })

  test('shows torrent warning when a web guest joins a host playing a torrent', () => {
    const guestSession: RoomSession = {
      ...idleSession,
      phase: 'live',
      role: 'guest',
      code: 'ABC123',
      participants: [{ id: 'host', name: 'Host', self: false, connected: true, joinedAt: 0 }],
    }
    const html = renderToStaticMarkup(
      <Together
        room={dummyRoom}
        session={guestSession}
        supportsLan={false}
        canHost={false}
        torrentBlocked
        onScreening={() => {}}
        onWatchScreening={() => {}}
        onRequestTitle={() => {}}
      />,
    )

    expect(html).toContain('The host is playing a torrent. Browsers can&#x27;t join this source.')
    expect(html).not.toContain('Open player')
    expect(html).not.toContain('The host has nothing playing yet.')
  })
})
