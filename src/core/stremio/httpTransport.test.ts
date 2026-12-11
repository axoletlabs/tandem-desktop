import { expect, test } from 'vitest'
import { HttpStatusError, responseBody } from './httpTransport'

test('returns the original response body for successful statuses', () => {
  expect(responseBody({ status: 201, body: '{"ok":true}', headers: {} })).toBe('{"ok":true}')
})

test('preserves the status and response body for HTTP failures', () => {
  expect(() => responseBody({ status: 429, body: 'Try later', headers: {} }))
    .toThrow(new HttpStatusError(429, 'Try later'))
})
