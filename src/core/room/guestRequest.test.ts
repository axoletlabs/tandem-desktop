import { expect, test } from 'vitest'
import { guestRequestTimeoutMs, requestIsExpired } from './roomModels'
import type { GuestRequest } from './roomModels'

test('askExpiresAfterThirtySeconds', () => {
  const received = 1_000_000
  const request: GuestRequest = {
    id: 'c1',
    kind: 'pause',
    at: received,
    name: 'Bo',
    receivedAt: received,
  }
  expect(requestIsExpired(request, received)).toBe(false)
  expect(requestIsExpired(request, received + 29_999)).toBe(false)
  expect(requestIsExpired(request, received + guestRequestTimeoutMs)).toBe(true)
  expect(requestIsExpired(request, received + 60_000)).toBe(true)
})
