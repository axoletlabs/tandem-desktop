#!/usr/bin/env node
import { createReadStream, existsSync, statSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const args = process.argv.slice(2)
function flagValue(name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}

const port = Number(flagValue('--port', process.env.PORT ?? '4178'))
const host = flagValue('--host', process.env.HOST ?? '127.0.0.1')
const distDir = path.resolve(flagValue('--dir', 'dist-web'))
const base = '/web/'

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

const server = http.createServer((req, res) => {
  if (!req.url || (req.method !== 'GET' && req.method !== 'HEAD')) {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Method not allowed')
    return
  }

  const parsed = new URL(req.url, `http://${host}:${port}`)
  const pathname = parsed.pathname

  if (pathname === '/' || pathname === '/web') {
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
  const headers = {
    'Content-Type': mimeTypes[ext] ?? 'application/octet-stream',
    'Cache-Control': cacheControlFor(relFinal),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  }
  if (relFinal === 'sw.js') headers['Service-Worker-Allowed'] = base

  res.writeHead(200, headers)
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  createReadStream(filePath).pipe(res)
})

server.listen(port, host, () => {
  console.log(`Tandem web preview serving ${distDir} at http://${host}:${port}${base}`)
})
