#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

const distDir = path.resolve(process.argv[2] ?? 'dist-web')

const forbidden = [
  '@tauri-apps',
  '__TAURI_INTERNALS__',
  '__TAURI_IPC__',
  'torrent_start',
  'torrent_status',
  'torrent_stop',
  'torrent_cancel',
  'lan_media_open',
  'lan_media_close',
  'mpv_available',
  'stremio_credential_read',
  'stremio_credential_save',
  'stremio_credential_clear',
  'telemetry_device',
  'telemetry_send',
  'update_prepare',
  'update_discard',
  'update_install',
  'room_socket_connect',
  'room_socket_listen',
  'stream_sources',
  'cancel_stream_sources',
  'timing_mark',
  'computer_start',
  'computer_stop',
  'computer_info',
  'computer_new_code',
  'computer_forget_phones',
  // The computer server's API: the HTTPS site never talks to a computer.
  '/__tandem',
]

const textExtensions = new Set(['.js', '.mjs', '.css', '.html', '.json', '.webmanifest', '.txt'])

function walk(dir) {
  const files = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) files.push(...walk(full))
    else files.push(full)
  }
  return files
}

const requiredPwaFiles = [
  'index.html',
  'manifest.webmanifest',
  'offline.html',
  'sw.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
]

const files = walk(distDir)
const relSet = new Set(files.map((file) => path.relative(distDir, file).split(path.sep).join('/')))
const missing = requiredPwaFiles.filter((file) => !relSet.has(file))
if (missing.length > 0) {
  console.error('Web bundle check failed — missing required PWA files:', missing.join(', '))
  process.exit(1)
}

const swSource = readFileSync(path.join(distDir, 'sw.js'), 'utf8')
const scopeMatch = swSource.match(/const SCOPE_PATH = ("[^"]+")/)
const precacheMatch = swSource.match(/const PRECACHE_URLS = (\[[\s\S]*?\]);/)
if (!scopeMatch || !precacheMatch) {
  console.error('Web bundle check failed — could not parse PRECACHE_URLS in sw.js')
  process.exit(1)
}
const scopePath = JSON.parse(scopeMatch[1])
const precacheUrls = JSON.parse(precacheMatch[1])
const precacheSet = new Set(precacheUrls)
for (const entry of precacheUrls) {
  if (!entry.startsWith(scopePath)) {
    console.error(`Web bundle check failed — sw.js precache entry outside the scope ${scopePath}: ${entry}`)
    process.exit(1)
  }
  const rel = entry.slice(scopePath.length) || 'index.html'
  if (!relSet.has(rel)) {
    console.error(`Web bundle check failed — sw.js precache entry missing from dist-web: ${entry}`)
    process.exit(1)
  }
}
// Every script and stylesheet must be precached, and so must the Latin Inter subsets. The full
// Inter files are fetched on first use only, when a title needs another script.
for (const rel of relSet) {
  const required = /^assets\/.+\.(?:js|css)$/.test(rel) || /^assets\/.+\.latin-[a-f0-9]+\.woff2$/.test(rel)
  if (required && !precacheSet.has(scopePath + rel)) {
    console.error(`Web bundle check failed — asset not precached by sw.js: ${rel}`)
    process.exit(1)
  }
}
const html = readFileSync(path.join(distDir, 'index.html'), 'utf8')
if (!/rel="stylesheet" href="[^"]*assets\/inter-latin-[a-f0-9]+\.css"/.test(html)) {
  console.error('Web bundle check failed — index.html does not link the Latin Inter stylesheet')
  process.exit(1)
}
if (/rel="preload" href="[^"]*assets\/inter_(?:regular|medium|semibold|bold)-[A-Za-z0-9_-]+\.woff2"/.test(html)) {
  console.error('Web bundle check failed — index.html preloads a full Inter file instead of the Latin subset')
  process.exit(1)
}
const violations = []
let totalRaw = 0
let totalGzip = 0
let jsRaw = 0
let jsGzip = 0
let cssRaw = 0
let cssGzip = 0

for (const file of files) {
  const rel = path.relative(distDir, file)
  const ext = path.extname(file).toLowerCase()
  const buf = readFileSync(file)
  const gz = gzipSync(buf, { level: 9 }).length
  totalRaw += buf.length
  totalGzip += gz
  if (ext === '.js' || ext === '.mjs') {
    jsRaw += buf.length
    jsGzip += gz
  } else if (ext === '.css') {
    cssRaw += buf.length
    cssGzip += gz
  }

  if (!textExtensions.has(ext)) continue
  const text = buf.toString('utf8')
  for (const needle of forbidden) {
    if (text.includes(needle)) {
      violations.push({ file: rel, needle })
    }
  }
}

if (violations.length > 0) {
  console.error('Web bundle check failed — forbidden desktop/Tauri markers found:')
  for (const { file, needle } of violations) {
    console.error(`  ${file}: ${needle}`)
  }
  process.exit(1)
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} kB`
console.log(
  `Web bundle clean (${files.length} files): JS ${kb(jsRaw)} (${kb(jsGzip)} gzip), `
  + `CSS ${kb(cssRaw)} (${kb(cssGzip)} gzip), total ${kb(totalRaw)} (${kb(totalGzip)} gzip).`,
)
