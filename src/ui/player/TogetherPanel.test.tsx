import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import type { RoomSession } from '../../core/room/roomModels'
import { TogetherPanel } from './TogetherPanel'

function panel(phase: RoomSession['phase'], role: RoomSession['role']) {
  const session: RoomSession = {
    phase, role, code: 'ABC123', local: false, port: 8987,
    participants: [{ id: 'host', name: 'Previous host', connected: true, self: role === 'host', joinedAt: 1 }],
    requests: role === 'host' ? [{ id: '1', kind: 'pause', name: 'Guest', at: 1, receivedAt: 1 }] : [],
    pendingRequest: role === 'guest' ? 'play' : undefined,
    pendingSince: 1,
  }
  return renderToStaticMarkup(<TogetherPanel session={session} onClose={() => {}} onResync={() => {}}
    onOpenRoom={() => {}} onAnswerRequest={() => {}} />)
}

test.each(['ended', 'error'] as const)('a %s room does not show old members or requests over solo playback', (phase) => {
  const guest = panel(phase, 'guest')
  expect(guest).toContain(phase === 'ended' ? 'Room ended' : 'Connection error')
  expect(guest).toContain('Open room')
  expect(guest).not.toContain('in the room')
  expect(guest).not.toContain('Previous host')
  expect(guest).not.toContain('Waiting for the host')
  const host = panel(phase, 'host')
  expect(host).not.toContain('ABC123')
  expect(host).not.toContain('Accept')
})

test('the live panel still shows the room and pending actions', () => {
  const host = panel('live', 'host')
  expect(host).toContain('ABC123')
  expect(host).toContain('Accept')
  expect(panel('live', 'guest')).toContain('Waiting for the host to play')
  expect(panel('reconnecting', 'guest')).toContain('Previous host')
})
