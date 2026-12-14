#!/usr/bin/env node
// Mixed content spike, server side.
//
// One HTTP server stands in for the Tandem desktop app on a Wi-Fi PC: it binds a private
// (non-loopback) IPv4 address and serves a byte-range video, an HLS playlist, a plain fetch
// endpoint and a WebSocket path. A second tiny server on loopback hands out the same test page
// so it can be exposed over HTTPS by a tunnel (`agenturl <page port>`).
//
// Loopback is exempt from mixed content rules, which is why the media must sit on a private
// address such as 192.168.x.x. On a machine without one, set SPIKE_MEDIA_HOST to a docker or
// bridge address (for example 172.17.0.1).
//
//   SPIKE_MEDIA_HOST=172.17.0.1 SPIKE_MEDIA_PORT=4191 SPIKE_PAGE_PORT=4190 \
//     node scripts/mixed-content/server.mjs
//   agenturl 4190
//   node scripts/mixed-content/run.mjs https://p4190.imlucky.me/mixed.html https
//   node scripts/mixed-content/run.mjs http://172.17.0.1:4191/mixed.html http
//
// Needs the HLS fixture the web suite cuts with ffmpeg under .tool-cache/web-hls.
import { readFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

function privateIPv4() {
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address.address)
        && !address.address.startsWith('172.17.')) {
        return address.address
      }
    }
  }
  return '172.17.0.1'
}

const mediaHost = process.env.SPIKE_MEDIA_HOST ?? privateIPv4()
const mediaPort = Number(process.env.SPIKE_MEDIA_PORT ?? 4191)
const pageHost = process.env.SPIKE_PAGE_HOST ?? '127.0.0.1'
const pagePort = Number(process.env.SPIKE_PAGE_PORT ?? 4190)
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..')
const mp4 = readFileSync(path.join(repo, 'tests/fixtures/dusk.mp4'))
const hlsDir = path.join(repo, '.tool-cache/web-hls')
const base = `http://${mediaHost}:${mediaPort}`

const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Tandem mixed content spike</title></head>
<body style="background:#111;color:#eee;font:16px system-ui">
<h1 id="origin"></h1>
<video id="mp4" src="${base}/stream/token/test.mp4" playsinline preload="metadata" width="200"></video>
<video id="hls" src="${base}/hls/index.m3u8" playsinline preload="metadata" width="200"></video>
<script>
  document.getElementById('origin').textContent = 'page origin: ' + location.origin
  window.__probe = { fetch: 'pending', xhr: 'pending', websocket: 'pending' }
  fetch('${base}/ping').then((r) => r.text())
    .then((t) => { window.__probe.fetch = 'ok ' + t }, (e) => { window.__probe.fetch = 'error' })
  try {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', '${base}/ping')
    xhr.onload = () => { window.__probe.xhr = 'ok ' + xhr.responseText }
    xhr.onerror = () => { window.__probe.xhr = 'error' }
    xhr.send()
  } catch (e) { window.__probe.xhr = 'throw' }
  try {
    const ws = new WebSocket('ws://${mediaHost}:${mediaPort}/ws')
    ws.onopen = () => { window.__probe.websocket = 'open'; ws.close() }
    ws.onerror = () => { window.__probe.websocket = 'error' }
  } catch (e) { window.__probe.websocket = 'throw' }
  window.__videos = () => ['mp4', 'hls'].map((id) => {
    const v = document.getElementById(id)
    return { id, readyState: v.readyState, errorCode: v.error ? v.error.code : null,
      duration: Number.isFinite(v.duration) ? v.duration : null }
  })
</script>
</body></html>`

const types = { '.mp4': 'video/mp4', '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t' }

http.createServer((req, res) => {
  if (req.url === '/mixed.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(page)
    return
  }
  res.writeHead(404)
  res.end()
}).listen(pagePort, pageHost, () => console.log(`test page: http://${pageHost}:${pagePort}/mixed.html`))

function file(res, body, type, head) {
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': String(body.length), 'Accept-Ranges': 'bytes' })
  if (head) res.end()
  else res.end(body)
}

http.createServer((req, res) => {
  const { pathname } = new URL(req.url, base)
  if (pathname === '/mixed.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(page)
  } else if (pathname === '/ping') {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' })
    res.end('pong')
  } else if (pathname === '/stream/token/test.mp4' || pathname === '/hls/seg0.ts') {
    const body = pathname.endsWith('.mp4') ? mp4 : readFileSync(path.join(hlsDir, 'seg0.ts'))
    const type = types[path.extname(pathname)]
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
    if (range) {
      const start = Number(range[1])
      const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1
      res.writeHead(206, {
        'Content-Type': type, 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${body.length}`,
      })
      res.end(body.subarray(start, end + 1))
    } else {
      file(res, body, type, req.method === 'HEAD')
    }
  } else if (pathname === '/hls/index.m3u8') {
    file(res, readFileSync(path.join(hlsDir, 'index.m3u8')), types['.m3u8'], req.method === 'HEAD')
  } else if (pathname === '/ws') {
    // Never upgraded on purpose: the browser has to refuse the connection before reaching here.
    res.writeHead(426)
    res.end()
  } else {
    res.writeHead(404)
    res.end()
  }
}).listen(mediaPort, mediaHost, () => console.log(`PC stand-in: ${base}/ (page ${base}/mixed.html)`))
