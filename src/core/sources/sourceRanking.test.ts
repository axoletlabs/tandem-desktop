import { expect, test } from 'vitest'
import type { StreamSource } from '../models/stremio'
import { indexSources, sourceKey } from './sourceRanking'

function source(title: string, fields: Partial<StreamSource> = {}): StreamSource {
  return {
    name: 'Addon', title, description: null, infoHash: null, fileIdx: null,
    url: null, sources: [], behaviorHints: null, ...fields,
  }
}

test('ranks the last working source, direct links, cache, peers, quality and size in order', () => {
  const previous = source('Previous 4K', { infoHash: 'first', fileIdx: 0 })
  const direct = source('Direct video', { url: 'https://example.test/video' })
  const cached = source('Cached 4K\n1 seed', { infoHash: 'cached', behaviorHints: { cached: true } })
  const fast = source('Fast 1080p\n👤 20 1 GB', { infoHash: 'fast' })
  const larger = source('Larger 1080p\n👤 20 2 GB', { infoHash: 'larger' })
  const lower = source('Lower 720p\n👤 20 800 MB', { infoHash: 'lower' })
  const fewer = source('Fewer 1080p\n👤 10 800 MB', { infoHash: 'fewer' })
  expect(indexSources([fewer, lower, larger, previous, cached, fast, direct], sourceKey(previous))
    .map((entry) => entry.source)).toEqual([previous, direct, cached, fast, larger, lower, fewer])
})

test('keeps distinct files within a torrent and collapses duplicate addon sources', () => {
  const first = source('', { infoHash: 'hash', fileIdx: 0, behaviorHints: { filename: 'path/Film.1080p.mkv' } })
  const second = { ...first, fileIdx: 1 }
  const results = indexSources([first, { ...first, name: 'Other addon' }, second])
  expect(results.map(({ key }) => key)).toEqual(['hash/0', 'hash/1'])
  expect(results[0].info).toMatchObject({ title: 'Film.1080p.mkv', quality: '1080p' })
})
