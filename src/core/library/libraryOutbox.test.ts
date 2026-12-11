import { expect, test } from 'vitest'
import { LibraryOutbox } from './libraryOutbox'
import { mediaItemFromPreview } from './stremioLibrary'

test('a failed library write survives restart and can be retried', async () => {
  const saved = new Map<string, string>()
  const storage = {
    get: (name: string) => saved.get(name) ?? null,
    set(name: string, value: string) { saved.set(name, value) },
  }
  const item = mediaItemFromPreview({ id: 'tt0000001', name: 'A title', poster: null, type: 'movie' })
  const outbox = new LibraryOutbox(storage, 'library')
  outbox.add(item, { inLibrary: true })
  const signal = new AbortController().signal
  await expect(outbox.flush(() => Promise.reject(new Error('Offline')), signal)).rejects.toThrow('Offline')

  const restored = new LibraryOutbox(storage, 'library')
  let attempts = 0
  await restored.flush((title, options) => {
    expect(title.id).toBe(item.id)
    expect(options.inLibrary).toBe(true)
    attempts += 1
    return Promise.resolve()
  }, signal)
  expect(attempts).toBe(1)
  expect(saved.get('library')).toBe('[]')
})
