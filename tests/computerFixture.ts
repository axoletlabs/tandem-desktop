import { randomBytes } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'

/**
 * A stand-in for the desktop app's "Use my computer" server (src-tauri/src/computer.rs), for the
 * phone half of the feature. It serves the real desktop bundle from `dist/` over plain HTTP with
 * the same marker script, and answers the same `/__tandem` routes with the same refusals, so the
 * page under test is the page a computer serves: same origin as its own media, no HTTPS.
 *
 * The Rust server has its own tests; this one only needs to keep the contract.
 */
export interface ComputerCall {
  method: string
  path: string
  token?: string
  body?: unknown
}

export interface FakeComputer {
  /** `http://127.0.0.1:<port>/`, the address a phone would open. */
  url: string
  /** The six digits Settings would show on the desktop. */
  code: string
  calls: ComputerCall[]
  /** Tokens the computer handed out, in order. */
  phones: string[]
  /** Info hashes of every stream started, with how often its status was asked for. */
  streams: Map<string, { magnet: string; fileIdx: number | null; filename: string | null; polls: number }>
  /** Stream ids whose DELETE arrived. */
  stopped: string[]
  /** Media requests answered, and the bytes sent. */
  media: { requests: number; bytes: number }
  /** How many times the app page was served. */
  pages: number
  /** Drop every `/__tandem` connection at once, as a computer with the app closed does. */
  setSleeping: (sleeping: boolean) => void
  /** "Forget all phones" on the desktop: every token stops working at once. */
  forgetPhones: () => void
  close: () => Promise<void>
}

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.map': 'application/json', '.txt': 'text/plain', '.webmanifest': 'application/manifest+json',
}

function json(response: ServerResponse, status: number, value: unknown) {
  const body = JSON.stringify(value)
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) })
  response.end(body)
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

export async function startComputer(options: { bundle?: string } = {}): Promise<FakeComputer> {
  const bundle = path.resolve(options.bundle ?? 'dist')
  const index = readFileSync(path.join(bundle, 'index.html'), 'utf8')
  const movie = readFileSync(path.resolve('tests/fixtures/dusk.mp4'))
  const computer: FakeComputer = {
    url: '',
    code: String(parseInt(randomBytes(4).toString('hex'), 16) % 1_000_000).padStart(6, '0'),
    calls: [],
    phones: [],
    streams: new Map(),
    stopped: [],
    media: { requests: 0, bytes: 0 },
    pages: 0,
    setSleeping: () => {},
    forgetPhones: () => {},
    close: async () => {},
  }
  let sleeping = false

  const server: Server = createServer((request, response) => {
    void answer(request, response)
  })

  async function answer(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const method = request.method ?? 'GET'
    if (url.pathname.startsWith('/__tandem')) {
      const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1]
      computer.calls.push({ method, path: url.pathname, token })
      if (sleeping) {
        request.socket.destroy()
        return
      }
      const paired = Boolean(token && computer.phones.includes(token))
      const refuse = (status: number, message: string) => json(response, status, { message })

      if (url.pathname === '/__tandem/status' && method === 'GET') {
        if (token && !paired) return refuse(401, 'This phone is no longer paired with the computer.')
        return json(response, 200, { version: '0.1.3', computer: 'DESKTOP-7', paired })
      }
      if (url.pathname === '/__tandem/pair' && method === 'POST') {
        const body = await readBody(request) as { code?: string; name?: string } | undefined
        computer.calls[computer.calls.length - 1].body = body
        if (!/application\/json/i.test(String(request.headers['content-type']))) return refuse(415, 'Send the pairing code as JSON.')
        if (body?.code?.trim() !== computer.code) return refuse(400, 'That code is wrong or has expired.')
        const issued = randomBytes(16).toString('hex')
        computer.phones.push(issued)
        return json(response, 200, { token: issued, computer: 'DESKTOP-7' })
      }
      if (url.pathname === '/__tandem/streams' && method === 'POST') {
        if (!token) return refuse(401, 'Pair this phone with the computer first.')
        if (!paired) return refuse(401, 'This phone is no longer paired with the computer.')
        const body = await readBody(request) as { magnet?: string; fileIdx?: number | null; filename?: string | null } | undefined
        computer.calls[computer.calls.length - 1].body = body
        if (!body?.magnet) return refuse(400, 'That source has an invalid info hash.')
        const id = randomBytes(16).toString('hex')
        computer.streams.set(id, { magnet: body.magnet, fileIdx: body.fileIdx ?? null, filename: body.filename ?? null, polls: 0 })
        return json(response, 201, { id, url: `/__tandem/streams/${id}/media`, fileIdx: body.fileIdx ?? 0 })
      }
      const stream = /^\/__tandem\/streams\/([0-9a-f]{32})(\/media)?$/.exec(url.pathname)
      if (!stream) return refuse(404, 'There is no such route on this computer.')
      const [, id, media] = stream
      if (media) {
        // No token: the id in the path is the capability, as on the real server.
        if (!computer.streams.has(id)) return refuse(404, 'The stream ended. Play the source again.')
        if (method !== 'GET' && method !== 'HEAD') return response.writeHead(405).end()
        computer.media.requests += 1
        const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '')
        const start = range ? Number(range[1]) : 0
        const end = range && range[2] ? Math.min(Number(range[2]), movie.length - 1) : movie.length - 1
        if (start > end) {
          response.writeHead(416, { 'Content-Range': `bytes */${movie.length}` })
          return response.end()
        }
        const headers: Record<string, string> = {
          'Content-Type': 'video/mp4', 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes',
        }
        if (range) {
          response.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${movie.length}` })
        } else {
          response.writeHead(200, headers)
        }
        if (method === 'HEAD' || start >= movie.length) return response.end()
        computer.media.bytes += end - start + 1
        response.end(movie.subarray(start, end + 1))
        return
      }
      if (!token) return refuse(401, 'Pair this phone with the computer first.')
      if (!paired) return refuse(401, 'This phone is no longer paired with the computer.')
      const open = computer.streams.get(id)
      if (!open) return refuse(404, 'The stream ended. Play the source again.')
      if (method === 'DELETE') {
        computer.streams.delete(id)
        computer.stopped.push(id)
        response.writeHead(204)
        return response.end()
      }
      open.polls += 1
      return json(response, 200, {
        status: { phase: 'ready', progress: 1, verifiedPrefixBytes: movie.length, verifiedBytes: movie.length, downloadBytesPerSecond: 0, peers: 1 },
      })
    }

    // The app bundle, the way the desktop server serves it: the marker goes in before </head>.
    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1))
    const file = path.resolve(bundle, relative)
    if (!file.startsWith(bundle + path.sep) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404)
      return response.end()
    }
    const type = mime[path.extname(file)] ?? 'application/octet-stream'
    const immutable = relative.startsWith('assets/')
    response.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    })
    if (relative === 'index.html') {
      computer.pages += 1
      return response.end(index.replace(/<\/head>/i, '<script type="application/json" id="tandem-computer">{"version":"0.1.3"}</script></head>'))
    }
    createReadStream(file).pipe(response)
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  computer.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  computer.setSleeping = (value) => { sleeping = value }
  computer.forgetPhones = () => { computer.phones.length = 0 }
  computer.close = () => new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })
  return computer
}
