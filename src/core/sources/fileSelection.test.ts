import { expect, test } from 'vitest'
import type { TorrentFileEntry } from './fileSelection'
import { isVideo, pickFile } from './fileSelection'

const files: TorrentFileEntry[] = [
  { index: 0, name: 'readme.txt', path: 'Movie/readme.txt', length: 1_000 },
  { index: 1, name: 'Movie.sample.mkv', path: 'Movie/Movie.sample.mkv', length: 5_000 },
  { index: 2, name: 'Movie.mkv', path: 'Movie/Movie.mkv', length: 100_000 },
  { index: 3, name: 'Movie.en.srt', path: 'Movie/Movie.en.srt', length: 2_000 },
  { index: 4, name: 'pad', path: 'Movie/pad', length: 0, isPad: true },
]

test('missing index picks the largest real video and skips samples', () => {
  expect(pickFile(files)).toBe(2)
})

test('explicit addon index wins', () => {
  expect(pickFile(files, 1)).toBe(1)
  expect(pickFile(files, 3)).toBe(3)
})

test('unknown explicit index falls back to a real file', () => {
  expect(pickFile(files, 99)).toBe(2)
})

test('requested name matches before size heuristics', () => {
  expect(pickFile(files, undefined, 'Movie.en.srt')).toBe(3)
  expect(pickFile(files, undefined, 'sample')).toBe(1)
})

test('guessed index is used when the request has no index', () => {
  expect(pickFile(files, undefined, undefined, 1)).toBe(1)
  expect(pickFile(files, undefined, undefined, 42)).toBe(2)
})

test('no video falls back to the largest non-pad file', () => {
  const archives: TorrentFileEntry[] = [
    { index: 0, name: 'a.bin', path: 'a.bin', length: 10 },
    { index: 1, name: 'b.bin', path: 'b.bin', length: 20 },
  ]
  expect(pickFile(archives)).toBe(1)
})

test('empty or pad-only torrents select nothing', () => {
  expect(pickFile([])).toBeUndefined()
  expect(pickFile([{ index: 0, name: 'pad', path: 'pad', length: 4, isPad: true }])).toBeUndefined()
})

test('recognises video extensions', () => {
  expect(isVideo('Movie.MKV')).toBe(true)
  expect(isVideo('episode.m2ts')).toBe(true)
  expect(isVideo('subtitles.srt')).toBe(false)
  expect(isVideo('no-extension')).toBe(false)
})
