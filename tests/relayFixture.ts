import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

/**
 * A stand-in for the Tandem relay's engine API (backend/server.mjs in axoletlabs/tandem),
 * with a computer behind it playing tests/fixtures/dusk.mp4. It listens on the fixed address
 * the web build was given (http://127.0.0.1:4180/engine) and answers with CORS for the preview
 * site at http://127.0.0.1:4179.
 */
export interface RelayCall {
  method: string
  path: string
  token?: string
  body?: unknown
}

export interface RelayMediaRequest {
  method: string
  id: string
  range?: string
  status: number
  bytes: number
}

export interface RelayStream {
  magnet: string
  fileIdx: number | null
  filename: string | null
  polls: number
}

export interface FakeRelay {
  /** The six digits the computer's Settings would show. */
  code: string
  calls: RelayCall[]
  /** Tokens handed out, in order. */
  tokens: string[]
  /** Streams started, keyed by id. */
  streams: Map<string, RelayStream>
  /** Stream ids whose DELETE arrived. */
  stopped: string[]
  /** Media requests answered, with their Range, status and bytes sent. */
  media: RelayMediaRequest[]
  /** Drop every connection at once, as a relay that went away does. */
  setSleeping: (sleeping: boolean) => void
  /** The computer disconnects from the relay, as closing Tandem on it does. */
  setEngineOnline: (online: boolean) => void
  close: () => Promise<void>
}

export const relayPort = 4180
export const relayBase = `http://127.0.0.1:${relayPort}/engine`
const pageOrigin = 'http://127.0.0.1:4179'
const computerName = 'DESKTOP-7'
const engineOfflineMessage = 'Your computer is offline.'
const unknownPhoneMessage = 'This phone is no longer paired with the computer.'
const endedMessage = 'The stream ended. Play the source again.'

const cors = {
  'Access-Control-Allow-Origin': pageOrigin,
  'Access-Control-Allow-Methods': 'GET, POST, DELETE',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
}

const fastMovie = readFileSync(new URL('./fixtures/dusk.mp4', import.meta.url))

/** Re-mux H.264/AAC without faststart. FFmpeg writes Matroska Cues at the end by default. */
export function tailIndexedMovie(container: 'mp4' | 'mkv' = 'mp4') {
  const path = resolve(`.tool-cache/relay-tail-${process.pid}.${container}`)
  mkdirSync('.tool-cache', { recursive: true })
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-stream_loop', container === 'mkv' ? '3' : '39', '-i', 'tests/fixtures/dusk.mp4', '-c', 'copy', path])
  try { return readFileSync(path) } finally { unlinkSync(path) }
}

function json(response: ServerResponse, status: number, value: unknown) {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    ...cors,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body)),
  })
  response.end(body)
}

function refuse(response: ServerResponse, status: number, message: string) {
  json(response, status, { message })
}

function noContent(response: ServerResponse) {
  response.writeHead(204, cors)
  response.end()
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

const bearer = (request: IncomingMessage): string | undefined =>
  /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1]

interface RelayOptions {
  movie?: Buffer
  mime?: string
  waitForTracks?: Promise<void>
  waitForDownload?: Promise<void>
  waitForIndex?: Promise<void>
  file?: { indexAtEnd?: boolean; browserPlayable?: boolean }
  progress?: number
}

export async function startRelay(options: RelayOptions = {}): Promise<FakeRelay> {
  const movie = options.movie ?? fastMovie
  const mime = options.mime ?? 'video/mp4'
  const relay: FakeRelay = {
    code: String(parseInt(randomBytes(4).toString('hex'), 16) % 1_000_000).padStart(6, '0'),
    calls: [],
    tokens: [],
    streams: new Map(),
    stopped: [],
    media: [],
    setSleeping: () => {},
    setEngineOnline: () => {},
    close: async () => {},
  }
  let sleeping = false
  let engineOnline = true

  const server: Server = createServer((request, response) => {
    void answer(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500, cors)
      response.end()
    })
  })

  async function answer(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${relayPort}`)
    const method = request.method ?? 'GET'
    const path = url.pathname
    const token = bearer(request)
    const call: RelayCall = { method, path, ...(token === undefined ? {} : { token }) }
    relay.calls.push(call)
    if (sleeping) {
      request.socket.destroy()
      return
    }
    if (method === 'OPTIONS') {
      noContent(response)
      return
    }
    if (!path.startsWith('/engine/')) {
      refuse(response, 404, 'Not found.')
      return
    }

    let body: Record<string, unknown> | undefined
    if (method === 'POST' && (path === '/engine/pair' || path === '/engine/streams')) {
      body = await readBody(request)
      call.body = body
    }

    const paired = token !== undefined && relay.tokens.includes(token)

    if (path === '/engine/pair' && method === 'POST') {
      const rawCode = body?.code
      const code = typeof rawCode === 'string' ? rawCode.trim() : undefined
      if (code !== relay.code) {
        refuse(response, 400, 'That code is wrong or has expired.')
        return
      }
      const issued = randomBytes(32).toString('hex')
      relay.tokens.push(issued)
      json(response, 200, { token: issued, engine: { name: computerName } })
      return
    }

    if (path === '/engine/pair' && method === 'DELETE') {
      if (token === undefined || !relay.tokens.includes(token)) {
        refuse(response, 401, unknownPhoneMessage)
        return
      }
      relay.tokens.splice(relay.tokens.indexOf(token), 1)
      noContent(response)
      return
    }

    if (path === '/engine/status' && method === 'GET') {
      if (token === undefined) {
        json(response, 200, { paired: false, engine: null })
        return
      }
      if (!paired) {
        refuse(response, 401, unknownPhoneMessage)
        return
      }
      json(response, 200, { paired: true, engine: { name: computerName, online: engineOnline } })
      return
    }

    if (path === '/engine/streams' && method === 'POST') {
      if (!paired) {
        refuse(response, 401, token === undefined ? 'Pair this phone with the computer first.' : unknownPhoneMessage)
        return
      }
      if (!engineOnline) {
        refuse(response, 503, engineOfflineMessage)
        return
      }
      const rawMagnet = body?.magnet
      const magnet = typeof rawMagnet === 'string' ? rawMagnet : undefined
      if (!magnet) {
        refuse(response, 400, 'That source has an invalid info hash.')
        return
      }
      const rawFileIdx = body?.fileIdx
      const fileIdx = typeof rawFileIdx === 'number' ? rawFileIdx : null
      const rawFilename = body?.filename
      const filename = typeof rawFilename === 'string' ? rawFilename : null
      const id = randomBytes(16).toString('hex')
      relay.streams.set(id, { magnet, fileIdx, filename, polls: 0 })
      json(response, 201, {
        id,
        url: `${relayBase}/${id}/media`,
        size: movie.length,
        mime,
        ...options.file,
        fileIdx: fileIdx ?? 0,
      })
      return
    }

    const stream = /^\/engine\/streams\/([0-9a-f]{32})$/.exec(path)
    if (stream) {
      const id = stream[1]
      if (!paired) {
        refuse(response, 401, token === undefined ? 'Pair this phone with the computer first.' : unknownPhoneMessage)
        return
      }
      if (method === 'GET') {
        const open = relay.streams.get(id)
        if (!engineOnline) {
          if (open) open.polls += 1
          refuse(response, 410, engineOfflineMessage)
          return
        }
        if (!open) {
          refuse(response, 404, endedMessage)
          return
        }
        open.polls += 1
        json(response, 200, {
          status: {
            ...options.file,
            phase: 'ready', progress: options.progress ?? 1, verifiedPrefixBytes: movie.length, verifiedBytes: movie.length,
            downloadBytesPerSecond: 0, peers: 1,
          },
        })
        return
      }
      if (method === 'DELETE') {
        if (!relay.streams.has(id)) {
          refuse(response, 404, endedMessage)
          return
        }
        relay.streams.delete(id)
        relay.stopped.push(id)
        noContent(response)
        return
      }
      refuse(response, 405, 'Method not allowed.')
      return
    }

    const media = /^\/engine\/([0-9a-f]{32})\/media$/.exec(path)
    if (media) {
      const id = media[1]
      const range = request.headers.range
      const record = (status: number, bytes: number) => {
        relay.media.push({ method, id, ...(range === undefined ? {} : { range }), status, bytes })
      }
      if (method !== 'GET' && method !== 'HEAD') {
        record(405, 0)
        refuse(response, 405, 'Method not allowed.')
        return
      }
      if (!engineOnline) {
        record(404, 0)
        refuse(response, 404, engineOfflineMessage)
        return
      }
      if (!relay.streams.has(id)) {
        record(404, 0)
        refuse(response, 404, endedMessage)
        return
      }
      async function sendBytes(start: number, end: number) {
        if (method === 'HEAD') { response.end(); return }
        if (options.waitForTracks) {
          // A slow torrent can supply the EBML header before the tracks and index.
          const split = Math.max(start, Math.min(end, 40))
          if (start < split) response.write(movie.subarray(start, split))
          if (split < end) await options.waitForTracks
          start = split
        }
        if (!options.waitForDownload) { response.end(movie.subarray(start, end)); return }
        // Expose the first 256 KiB and the tail independently. Seeking to the index
        // must work even when the middle of the file cannot be downloaded yet.
        if (start >= movie.length / 2) {
          await options.waitForIndex
        } else {
          const split = Math.min(end, start + 256 * 1024)
          response.write(movie.subarray(start, split))
          if (split < end) await options.waitForDownload
          start = split
        }
        response.end(movie.subarray(start, end))
      }
      const baseHeaders = { ...cors, 'Content-Type': mime, 'Accept-Ranges': 'bytes' }
      if (range === undefined) {
        record(200, method === 'HEAD' ? 0 : movie.length)
        response.writeHead(200, { ...baseHeaders, 'Content-Length': String(movie.length) })
        await sendBytes(0, movie.length)
        return
      }
      const match = /^bytes=(\d*)-(\d*)$/.exec(range)
      const size = movie.length
      let start = 0
      let end = size - 1
      let unsatisfiable = !match || (match[1] === '' && match[2] === '')
      if (match && !unsatisfiable) {
        if (match[1] === '') {
          const suffix = Number(match[2])
          if (suffix === 0) unsatisfiable = true
          else start = Math.max(0, size - suffix)
        } else {
          start = Number(match[1])
          end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
        }
      }
      if (unsatisfiable || start >= size || start > end) {
        record(416, 0)
        response.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${size}` })
        response.end()
        return
      }
      const length = end - start + 1
      record(206, method === 'HEAD' ? 0 : length)
      response.writeHead(206, {
        ...baseHeaders,
        'Content-Length': String(length),
        'Content-Range': `bytes ${start}-${end}/${size}`,
      })
      await sendBytes(start, end + 1)
      return
    }

    refuse(response, 404, 'Not found.')
  }

  await new Promise<void>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        reject(new Error(`The relay stand-in needs 127.0.0.1:${relayPort}, but that port is already in use. Stop whatever else is listening there and run the suite again.`))
        return
      }
      reject(error)
    }
    server.once('error', onError)
    server.listen(relayPort, '127.0.0.1', () => {
      server.off('error', onError)
      resolve()
    })
  })

  relay.setSleeping = (value) => { sleeping = value }
  relay.setEngineOnline = (value) => { engineOnline = value }
  relay.close = () => new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })
  return relay
}
