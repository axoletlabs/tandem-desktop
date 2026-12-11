import type { ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { artworkOrigins } from './src/native/artworkOrigins.ts'

// Missing CDN artwork still gets the same placeholder as titles without an image URL.
const transparentPixel = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
const allowedOrigins = new Set<string>([...Object.values(artworkOrigins), 'https://image.tmdb.org'])

export function viteArtwork(): Plugin {
  return {
    name: 'tandem-artwork',
    configureServer(server) {
      server.middlewares.use('/_artwork', (request, response, next) => {
        if (request.method !== 'GET' || !request.url) {
          next()
          return
        }
        const path = URL.parse(request.url, 'http://127.0.0.1')
        if (!path) {
          next()
          return
        }
        const [, name, ...parts] = path.pathname.split('/')
        const origin = Object.entries(artworkOrigins).find(([key]) => key === name)?.[1]
        if (!origin || !parts.length) {
          next()
          return
        }
        const remote = new URL(origin)
        remote.pathname = `/${parts.join('/')}`
        remote.search = path.search
        void serveArtwork(remote, response)
      })
    },
  }
}

async function serveArtwork(url: URL, result: ServerResponse): Promise<void> {
  const options = {
    redirect: 'manual' as const,
    signal: AbortSignal.timeout(10_000),
    headers: {
      'User-Agent': 'Tandem/0.1 (Desktop)',
      Referer: 'https://tandem.axolet.com/',
    },
  }

  try {
    let image = await fetch(url, options)
    for (let hop = 0; hop < 3 && image.status >= 300 && image.status < 400; hop++) {
      const location = image.headers.get('location')
      if (!location) break
      const next = new URL(location, url)
      if (!allowedOrigins.has(next.origin)) break
      await image.body?.cancel()
      url = next
      image = await fetch(url, options)
    }

    const type = image.headers.get('content-type')
    if (image.ok && type && /^image\/(?:webp|jpeg|png|gif|avif)(?:;|$)/i.test(type)) {
      const body = Buffer.from(await image.arrayBuffer())
      result.writeHead(200, {
        'Content-Type': type,
        'Cache-Control': image.headers.get('cache-control') ?? 'public, max-age=3600',
      }).end(body)
      return
    }
    await image.body?.cancel()
  } catch {
    // Serve the placeholder for unreachable images as well.
  }
  result.writeHead(200, { 'Content-Type': 'image/gif', 'Cache-Control': 'public, max-age=30' }).end(transparentPixel)
}
