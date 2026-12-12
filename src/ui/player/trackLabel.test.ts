import { expect, test } from 'vitest'
import { trackLabel } from './trackLabel'

test('shows language names without repeating codes or losing numbered tracks', () => {
  expect(trackLabel('eng', 'eng')).toEqual({ label: 'English' })
  expect(trackLabel('Audio 2', 'hi')).toEqual({ label: 'Hindi', detail: 'Audio 2' })
  expect(trackLabel('Commentary', 'English')).toEqual({ label: 'Commentary', detail: 'English' })
  expect(trackLabel('English · Studio', 'en')).toEqual({ label: 'English', detail: 'Studio' })
})

test('keeps useful titles when a provider has missing language information', () => {
  expect(trackLabel('Original mix', 'und')).toEqual({ label: 'Original mix' })
  expect(trackLabel('unknown', 'en')).toEqual({ label: 'English' })
  expect(trackLabel(' ', '---')).toEqual({ label: 'Unnamed track' })
})
