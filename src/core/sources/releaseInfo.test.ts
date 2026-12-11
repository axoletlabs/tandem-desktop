import { expect, test } from 'vitest'
import { parseReleaseInfo } from './releaseInfo'

function parse(name: string, title: string, description?: string | null, fileName?: string | null) {
  return parseReleaseInfo(name, title, description, fileName)
}

test('comet filename fills the title when the stream has none', () => {
  const info = parse(
    '[TORRENT🔴] Comet 1080p',
    '',
    '📄 The.Bourne.Identity.2002.1080p.BluRay.x264\n📹 x264\n⭐ 1080p\n👤 142 💾 744.0 MB 🔎 Comet|Torrentio',
    'The.Bourne.Identity.2002.1080p.BluRay.x264-GROUP',
  )
  expect(info.title).toBe('The Bourne Identity')
  expect(info.year).toBe('2002')
  expect(info.quality).toBe('1080p')
  expect(info.source).toBe('BluRay')
  expect(info.codec).toBe('H.264')
  expect(info.provider).toBe('Comet')
  expect(info.seeders).toBe(142)
  expect(info.size).toBe('744.0 MB')
})

test('description supplies the release name when title and filename are empty', () => {
  const info = parse('Comet 720p', '', '📄 Big.Buck.Bunny.2008.720p\n👤 12 💾 700 MB')
  expect(info.title).toBe('Big Buck Bunny')
  expect(info.year).toBe('2008')
  expect(info.quality).toBe('720p')
  expect(info.seeders).toBe(12)
  expect(info.size).toBe('700 MB')
})

test('reads quality, vision and audio out of a remux name', () => {
  const info = parse(
    'Torrentio\n4k HDR',
    'The Odyssey 2026 2160p UHD Blu-ray Remux HDR HEVC DTS-HD MA 5 1-CiNEPHiLES',
    '1123 82.2 GB 1337x',
  )
  expect(info.quality).toBe('4K')
  expect(info.vision).toBe('HDR')
  expect(info.audio).toBe('DTS-HD 5.1')
  expect(info.codec).toBe('HEVC')
  expect(info.source).toBe('BluRay')
  expect(info.size).toBe('82.2 GB')
  expect(info.seeders).toBe(1123)
  expect(info.provider).toBe('Torrentio')
})

test('keeps dolby vision apart from plain hdr', () => {
  const info = parse(
    'Torrentio\n4k DV | HDR10+',
    'The.Odyssey.2026.2160p.Hybrid.UHD.BluRay.REMUX.DV.HDR10+.MULTI.DTS.MA.H265-BTM',
    '695 91.2 GB EXT',
  )
  expect(info.quality).toBe('4K')
  expect(info.vision).toBe('DV HDR10+')
  expect(info.codec).toBe('HEVC')
  expect(info.languages).toContain('Multi')
  expect(info.seeders).toBe(695)
})

test('title stops before the release attributes', () => {
  const info = parse('Torrentio\n1080p', 'The Odyssey 2026 1080p WEB-DL AAC 5.1 x264-GROUP')
  expect(info.title).toBe('The Odyssey')
  expect(info.year).toBe('2026')
  expect(info.quality).toBe('1080p')
  expect(info.source).toBe('WEB')
})

test('a name without attributes still yields a title', () => {
  const info = parse('Torrentio', 'Big Buck Bunny')
  expect(info.title).toBe('Big Buck Bunny')
  expect(info.quality).toBeUndefined()
  expect(info.languages).toEqual([])
})

test('detail drops the title and the attributes already shown as chips', () => {
  const info = parse(
    'Torrentio\n1080p',
    'The Odyssey 2026 1080p WEB-DL AAC 5.1 x264-GROUP',
    '800 8.1 GB 1337x · //',
  )
  expect(info.detail).toBe('GROUP')
  expect(info.detail).not.toContain('2026')
  expect(info.detail).not.toContain('1080p')
})
