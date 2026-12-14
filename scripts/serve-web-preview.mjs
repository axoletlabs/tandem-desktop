#!/usr/bin/env node
import { createReadStream, existsSync, statSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createGzip } from 'node:zlib'

const args = process.argv.slice(2)
function flagValue(name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}

const port = Number(flagValue('--port', process.env.PORT ?? '4178'))
const host = flagValue('--host', process.env.HOST ?? '127.0.0.1')
const distDir = path.resolve(flagValue('--dir', 'dist-web'))
const base = (() => {
  const raw = flagValue('--base', process.env.TANDEM_WEB_BASE ?? '/web/')
  const withLead = raw.startsWith('/') ? raw : `/${raw}`
  return withLead.endsWith('/') ? withLead : `${withLead}/`
})()
// Test hooks let the Playwright suite simulate a new deploy. They stay off for real previews.
const testHooks = process.env.TANDEM_PREVIEW_TEST_HOOKS === '1'
let swBuildOverride = null

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
}

function cacheControlFor(relPath) {
  if (relPath === 'index.html' || relPath === 'sw.js' || relPath === 'manifest.webmanifest' || relPath === 'offline.html') {
    return 'no-cache'
  }
  if (relPath.startsWith('assets/')) {
    return 'public, max-age=31536000, immutable'
  }
  return 'public, max-age=3600'
}

const compressible = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg', '.txt'])
const compressedCache = new Map()

/** gzip text responses in memory (keyed by path and mtime), like the production host does. */
function readGzipped(filePath) {
  const mtimeMs = statSync(filePath).mtimeMs
  const cached = compressedCache.get(filePath)
  if (cached && cached.mtimeMs === mtimeMs) return cached.buffer
  return new Promise((resolve, reject) => {
    const chunks = []
    createReadStream(filePath)
      .pipe(createGzip({ level: 9 }))
      .on('data', (chunk) => chunks.push(chunk))
      .on('end', () => {
        const buffer = Buffer.concat(chunks)
        compressedCache.set(filePath, { mtimeMs, buffer })
        resolve(buffer)
      })
      .on('error', reject)
  })
}

function acceptsGzip(req) {
  return /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'POST' && testHooks && req.url === '/__test__/sw-build') {
    const body = await readBody(req)
    const id = /^[a-f0-9]{1,32}$/.test(body.trim()) ? body.trim() : null
    if (!id) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Expected a hex build id')
      return
    }
    swBuildOverride = id
    res.writeHead(204)
    res.end()
    return
  }

  if (!req.url || (req.method !== 'GET' && req.method !== 'HEAD')) {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Method not allowed')
    return
  }

  const parsed = new URL(req.url, `http://${host}:${port}`)
  const pathname = parsed.pathname

  if (pathname === '/' || pathname === base.slice(0, -1)) {
    res.writeHead(302, { Location: `${base}${parsed.search}` })
    res.end()
    return
  }

  if (!pathname.startsWith(base)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Not found')
    return
  }

  let rel = pathname.slice(base.length)
  if (rel === '' || rel.endsWith('/')) rel = `${rel}index.html`

  let decoded
  try {
    decoded = decodeURIComponent(rel)
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Bad request')
    return
  }

  const resolved = path.resolve(distDir, decoded)
  if (resolved !== distDir && !resolved.startsWith(`${distDir}${path.sep}`)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Forbidden')
    return
  }

  let filePath = resolved
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    if (!path.extname(decoded)) {
      filePath = path.join(distDir, 'index.html')
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not found')
      return
    }
  }

  const relFinal = path.relative(distDir, filePath).split(path.sep).join('/')
  const ext = path.extname(filePath).toLowerCase()
  const gzip = compressible.has(ext) && acceptsGzip(req)
  const swOverride = relFinal === 'sw.js' && swBuildOverride
  const headers = {
    'Content-Type': mimeTypes[ext] ?? 'application/octet-stream',
    'Cache-Control': cacheControlFor(relFinal),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    ...(gzip ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}),
  }
  if (relFinal === 'sw.js') headers['Service-Worker-Allowed'] = base

  res.writeHead(200, headers)
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  if (swOverride) {
    const source = await new Promise((resolve, reject) => {
      const chunks = []
      createReadStream(filePath)
        .on('data', (chunk) => chunks.push(chunk))
        .on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        .on('error', reject)
    })
    const body = Buffer.from(source.replace(/const BUILD_ID = "[a-f0-9]+"/, `const BUILD_ID = "${swBuildOverride}"`))
    res.end(gzip ? await new Promise((resolve, reject) => {
      const chunks = []
      const stream = createGzip({ level: 9 })
      stream.on('data', (chunk) => chunks.push(chunk)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject)
      stream.end(body)
    }) : body)
    return
  }
  if (gzip) {
    res.end(await readGzipped(filePath))
    return
  }
  createReadStream(filePath).pipe(res)
})

server.listen(port, host, () => {
  console.log(`Tandem web preview serving ${distDir} at http://${host}:${port}${base}`)
})
