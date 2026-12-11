import { DiskCache } from '../core/stremio/diskCache'

const cacheName = 'tandem-catalog-v1'

function location(key: string): string {
  return new URL(`/_cache/${key}`, window.location.href).href
}

export const catalogCache = new DiskCache({
  async get(key) {
    const match = await (await caches.open(cacheName)).match(location(key))
    return match?.text()
  },
  async put(key, value) {
    await (await caches.open(cacheName)).put(location(key), new Response(value))
  },
  async remove(key) {
    await (await caches.open(cacheName)).delete(location(key))
  },
  async keys() {
    return (await (await caches.open(cacheName)).keys()).map((request) => new URL(request.url).pathname.split('/').at(-1) ?? '')
  },
  async clear() {
    await caches.delete(cacheName)
  },
})
