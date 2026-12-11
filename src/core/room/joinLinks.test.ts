import { expect, test } from 'vitest'
import { describeJoinTarget, parseJoinLink, shareJoinLink } from './joinLinks'

const local = { code: 'ABC123', host: '192.168.1.20', port: 8987 }
const relay = { code: 'ABC123', port: 8987 }

test('parses a LAN app link', () => {
  expect(parseJoinLink('tandem://192.168.1.20:8987/ABC123')).toEqual(local)
})

test('normalizes the scheme and code while retaining the host name', () => {
  expect(parseJoinLink('TANDEM://Living-Room.local:9000/abc123'))
    .toEqual({ code: 'ABC123', host: 'Living-Room.local', port: 9000 })
})

test('parses a relay app link', () => {
  expect(parseJoinLink('tandem://join/ABC123')).toEqual(relay)
})

test('parses a bare relay code', () => {
  expect(parseJoinLink('  abc123 \n')).toEqual(relay)
})

test('parses the LAN share text', () => {
  expect(parseJoinLink('192.168.1.20:8987  ·  ABC123')).toEqual(local)
})

test('rejects invalid codes, hosts, ports and unrelated links', () => {
  for (const value of [
    null, '', 'tandem://192.168.1.20:0/ABC123', 'tandem://192.168.1.20:70000/ABC123',
    'tandem://192.168.1.20:8987/ABC12', 'tandem://bad host:8987/ABC123', 'https://192.168.1.20:8987/ABC123',
    'https://tandem.axolet.com/j/ABC12', 'https://evil.example/j/ABC123',
  ]) expect(parseJoinLink(value)).toBeNull()
})

test('parses a relay HTTPS join link', () => {
  expect(parseJoinLink('https://tandem.axolet.com/j/abc123')).toEqual(relay)
})

test('parses a LAN hint in the HTTPS join link', () => {
  expect(parseJoinLink('https://tandem.axolet.com/j/ABC123?h=192.168.1.20:8987')).toEqual(local)
})

test('falls back to the relay if the host hint is malformed', () => {
  expect(parseJoinLink('https://tandem.axolet.com/j/ABC123?h=bad%20host:8987')).toEqual(relay)
})

test('round-trips an HTTPS LAN link', () => {
  const link = shareJoinLink({ ...local, code: 'abc123' })
  expect(link).toBe('https://tandem.axolet.com/j/ABC123?h=192.168.1.20:8987')
  expect(parseJoinLink(link)).toEqual(local)
})

test('round-trips an HTTPS relay link', () => {
  const link = shareJoinLink({ ...relay, code: 'abc123' })
  expect(link).toBe('https://tandem.axolet.com/j/ABC123')
  expect(parseJoinLink(link)).toEqual(relay)
})

test('matches the Android share copy', () => {
  expect(describeJoinTarget(local)).toBe('192.168.1.20:8987  ·  ABC123')
  expect(describeJoinTarget({ ...relay, code: 'abc123' })).toBe('ABC123')
})
