import { expect, test } from 'vitest'
import { deviceText, sanitizeDevice } from './device'

test('device strings keep plain characters, collapse whitespace and cap their length', () => {
  expect(deviceText('  Linux   6.8  ', 24)).toBe('Linux 6.8')
  expect(deviceText('Windows 11 (24H2) 🚀', 24)).toBe('Windows 11 (24H2)')
  expect(deviceText('a'.repeat(40), 24)).toHaveLength(24)
  expect(deviceText('x86_64', 16)).toBe('x86_64')
  expect(deviceText('nope', 8)).toBe('nope')
  expect(deviceText(undefined, 16)).toBe('')
  expect(deviceText(7, 16)).toBe('')
})

test('the compact device facts are sanitized and numbers are clamped', () => {
  const facts = sanitizeDevice({
    os: '  macOS   15.2  ',
    abi: 'aarch64',
    w: 1512.4,
    h: -20,
    dpi: 99999,
    l: 'EN-GB',
    gpu: 'Apple M3 Pro',
  })
  expect(facts).toEqual({
    os: 'macOS 15.2',
    abi: 'aarch64',
    w: 1512,
    h: 0,
    dpi: 1000,
    l: 'en-gb',
    gpu: 'Apple M3 Pro',
  })
})

test('a missing or unusable GPU is left out instead of sent empty', () => {
  expect(sanitizeDevice({ os: 'Linux', abi: 'x86_64', w: 1, h: 1, dpi: 96, l: 'en', gpu: '  ' })).toEqual({
    os: 'Linux',
    abi: 'x86_64',
    w: 1,
    h: 1,
    dpi: 96,
    l: 'en',
  })
  expect(sanitizeDevice(null)).toEqual({ os: '', abi: '', w: 0, h: 0, dpi: 0, l: '' })
  expect(
    sanitizeDevice({ os: 'Linux', abi: 'x86_64', w: Number.NaN, h: Number.POSITIVE_INFINITY, dpi: 96, l: 'en' }),
  ).toEqual({ os: 'Linux', abi: 'x86_64', w: 0, h: 0, dpi: 96, l: 'en' })
})
