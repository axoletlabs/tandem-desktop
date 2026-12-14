import assert from 'node:assert/strict'
import manifest from '../../package.json' with { type: 'json' }
import { spawn, execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createConnection, createServer as createTcpServer } from 'node:net'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as pause } from 'node:timers/promises'

const driver = spawn(resolve(process.env.CARGO_HOME, 'bin', 'tauri-driver.exe'),
  ['--native-driver', process.env.TANDEM_EDGE_DRIVER], { stdio: 'inherit' })
let startError
driver.on('error', (error) => { startError = error })
let app
let secondInstance
let session
const dir = resolve('captures', 'windows')
await mkdir(dir, { recursive: true })

async function send(path, method = 'GET', body) {
  const response = await fetch(`http://127.0.0.1:4444${path}`, {
    method,
    ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(path === '/session' ? 120_000 : 30_000),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.value?.message ?? `WebDriver HTTP ${response.status}`)
  return result.value
}

async function until(check, description) {
  let lastError
  for (let attempt = 0; attempt < 60; attempt++) {
    if (startError) throw startError
    if (driver.exitCode !== null) throw new Error(`tauri-driver exited with code ${driver.exitCode}`)
    try {
      if (await check()) return
    } catch (error) { lastError = error }
    await pause(500)
  }
  throw new Error(description, { cause: lastError })
}

function debuggingPortOpen() {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port: 9222 })
    const finish = (open) => {
      socket.destroy()
      resolve(open)
    }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.setTimeout(500, () => finish(false))
  })
}

const request = (path, method, body) => send(`/session/${session}${path}`, method, body)
const evaluate = (script) => request('/execute/sync', 'POST', { script, args: [] })
const click = async (value) => {
  const element = await request('/element', 'POST', { using: 'css selector', value })
  await request(`/element/${element['element-6066-11e4-a52e-4f735466cecf']}/click`, 'POST', {})
}
const capture = async (name) => {
  await until(() => evaluate('return document.fonts.status === "loaded"'), 'Tandem fonts did not load')
  const png = Buffer.from(await request('/screenshot'), 'base64')
  assert.equal(png.readUInt32BE(0), 0x89504e47, 'WebDriver returned a PNG screenshot')
  console.log(`Captured ${name} at ${png.readUInt32BE(16)}×${png.readUInt32BE(20)}`)
  await writeFile(resolve(dir, `${name}.png`), png)
}

async function checkLanMedia() {
  const upstream = createServer((request, response) => {
    if (request.url === '/redirect.mp4') {
      response.writeHead(302, { Location: '/sample.mp4' }).end()
      return
    }
    const ranged = request.headers.range === 'bytes=1-3'
    response.writeHead(ranged ? 206 : 200, {
      'Content-Type': 'video/mp4',
      'Content-Length': ranged ? '3' : '5',
      'Accept-Ranges': 'bytes',
      ...(ranged && { 'Content-Range': 'bytes 1-3/5' }),
    })
    response.end(request.method === 'HEAD' ? undefined : ranged ? 'bcd' : 'abcde')
  })
  let lease
  try {
    await new Promise((resolve, reject) => {
      upstream.once('error', reject)
      upstream.listen(0, '127.0.0.1', resolve)
    })
    const source = { url: `http://127.0.0.1:${upstream.address().port}/redirect.mp4`, host: '127.0.0.1' }
    lease = await evaluate(`return window.__TAURI_INTERNALS__.invoke('lan_media_open', ${JSON.stringify(source)})`)
    const head = await fetch(lease.url, { method: 'HEAD', signal: AbortSignal.timeout(5_000) })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-length'), '5')
    const part = await fetch(lease.url, { headers: { Range: 'bytes=1-3' }, signal: AbortSignal.timeout(5_000) })
    assert.equal(part.status, 206)
    assert.equal(part.headers.get('content-range'), 'bytes 1-3/5')
    assert.equal(await part.text(), 'bcd')
  } finally {
    upstream.close()
    upstream.closeAllConnections()
    if (lease) await evaluate(`return window.__TAURI_INTERNALS__.invoke('lan_media_close', ${JSON.stringify({ id: lease.id })})`)
  }
}

async function checkLanRoom() {
  await evaluate(`const connection = document.querySelector('#room-connection')
    connection.value = 'lan'
    connection.dispatchEvent(new Event('change', { bubbles: true }))`)
  await click('form:has(#room-connection) button[type=submit]')
  const roomCode = 'return document.querySelector(\'strong[aria-label="Room code"]\')?.textContent ?? ""'
  await until(() => evaluate(roomCode), 'Tandem did not start a LAN room')
  const code = await evaluate(roomCode)
  assert.match(code, /^[A-Z0-9]{6}$/)

  const socket = createConnection({ host: '127.0.0.1', port: 8987 })
  const frames = createInterface({ input: socket, crlfDelay: Infinity })
  let connectionError
  frames.on('error', (error) => { connectionError = error; frames.close() })
  socket.setTimeout(20_000, () => socket.destroy())
  socket.write(`${JSON.stringify({ t: 'join', code, name: 'CI guest' })}\n`)
  let joined = false
  let ended = false
  try {
    for await (const line of frames) {
      const frame = JSON.parse(line)
      if (frame.t === 'room') {
        assert.equal(frame.code, code)
        assert.match(frame.selfId, /^g\d+$/)
        joined = true
      } else if (frame.t === 'roster' && frame.guests.some((guest) => guest.self && guest.name === 'CI guest')) {
        await until(() => evaluate('return document.querySelector(".room-members")?.textContent.includes("CI guest")'),
          'Tandem did not show the LAN guest')
        await capture('lan-room')
        await click('.together-heading button')
      } else if (frame.t === 'state' && frame.end) {
        ended = true
        break
      }
    }
    if (connectionError) throw connectionError
    assert.ok(joined && ended, 'The LAN guest received the room and the terminal state frame')
  } finally {
    frames.close()
    socket.destroy()
  }
}

async function checkLanGuest() {
  const host = createTcpServer()
  let guest
  let join
  let failure
  host.on('connection', (socket) => {
    if (guest) return socket.destroy()
    guest = socket
    const frames = createInterface({ input: socket, crlfDelay: Infinity })
    frames.on('error', (error) => { failure = error })
    frames.once('line', (line) => { join = line })
  })
  try {
    await new Promise((resolve, reject) => {
      host.once('error', reject)
      host.listen(0, '127.0.0.1', resolve)
    })
    await until(() => evaluate('return Boolean(document.querySelector("#room-code-input"))'),
      'The LAN host did not return to the lobby')
    const code = 'TST123'
    const invite = `tandem://127.0.0.1:${host.address().port}/${code}`
    const input = await request('/element', 'POST', { using: 'css selector', value: '#room-code-input' })
    await request(`/element/${input['element-6066-11e4-a52e-4f735466cecf']}/value`, 'POST', { text: invite })
    await click('form:has(#room-code-input) button[type=submit]')
    await until(() => join || failure, 'Tandem did not send a LAN join frame')
    if (failure) throw failure
    const hello = JSON.parse(join)
    assert.equal(hello.t, 'join')
    assert.equal(hello.code, code)
    const sendFrame = (frame) => guest.write(`${JSON.stringify(frame)}\n`)
    sendFrame({ t: 'room', code, selfId: 'g1', selfName: 'CI guest' })
    sendFrame({ t: 'roster', host: { name: 'CI host' }, guests: [{ id: 'g1', name: 'CI guest', self: true }] })
    await until(() => evaluate(`
      const members = document.querySelectorAll('.room-members .together-member-name')
      return members.length === 2 && members[0].textContent === 'CI host' && members[1].textContent === 'CI guest'
    `), 'The Windows guest did not display both LAN participants')
    await capture('lan-guest')
    sendFrame({ t: 'state', playing: false, end: true })
    await until(() => evaluate(`return Boolean(document.querySelector('#room-code-input')) &&
      document.querySelector('main').textContent.includes('Room ended')`),
      'The guest did not return to the lobby after the host ended the room')
  } finally {
    guest?.destroy()
    host.close()
  }
}

const stop = (process) => {
  if (process?.pid && process.exitCode === null) {
    try { execFileSync('taskkill.exe', ['/PID', String(process.pid), '/T', '/F'], { stdio: 'ignore' }) }
    catch { process.kill() }
  }
}

try {
  const profile = await mkdtemp(resolve(process.env.RUNNER_TEMP, 'tandem-webview-'))
  const debuggerAddress = '127.0.0.1:9222'
  app = spawn(resolve('src-tauri/target/debug/tandem-desktop.exe'), [], {
    env: {
      ...process.env,
      TAURI_WEBVIEW_AUTOMATION: 'true',
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9222',
    },
    stdio: 'inherit',
  })
  app.on('error', (error) => { startError = error })
  await until(async () => {
    if (app.exitCode !== null) {
      startError = new Error(`Tandem exited with code ${app.exitCode}`)
      return false
    }
    return debuggingPortOpen()
  }, 'Tandem did not open the WebView2 debugging port')
  await until(async () => {
    const response = await fetch(`http://${debuggerAddress}/json/list`, { signal: AbortSignal.timeout(1_000) })
    const targets = await response.json()
    return Array.isArray(targets) && targets.some((target) => target.type === 'page')
  }, 'Tandem did not expose a WebView2 target')
  await until(async () => (await send('/status')).ready, 'WebDriver did not become ready')
  const result = await send('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        browserName: 'webview2',
        'ms:edgeChromium': true,
        'ms:edgeOptions': { debuggerAddress },
      },
    },
  })
  session = result.sessionId
  assert.ok(session, 'WebDriver started Tandem')
  await until(() => evaluate('return document.querySelector("main h1")?.textContent === "Discover"'),
    'Tandem did not show Discover')
  assert.equal(await evaluate('return Boolean(window.__TAURI_INTERNALS__)'), true)
  assert.equal(await evaluate("return window.__TAURI_INTERNALS__.invoke('mpv_available')"), true,
    'Tandem can load its LGPL libmpv runtime')
  await capture('discover')
  await click('nav a[href="#together"]')
  await until(() => evaluate('return document.querySelector("main h1")?.textContent === "Together"'),
    'Together did not open')
  assert.equal(await evaluate('return Boolean(document.querySelector("#room-connection option[value=lan]"))'), true)
  await capture('together')
  await checkLanRoom()
  await checkLanGuest()
  await checkLanMedia()
  await click('nav a[href="#settings"]')
  await until(() => evaluate('return document.querySelector("main h1")?.textContent === "Settings"'),
    'Settings did not open')
  await until(() => evaluate('return [...document.querySelectorAll("main input[role=switch]")].some(input => input.labels[0]?.textContent.includes("Open Tandem at sign-in") && !input.disabled)'),
    'The startup plugin did not answer')
  await capture('settings')
  await click('button[aria-controls="settings-panel-updates"]')
  await click('section[aria-labelledby="settings-updates"] button')
  await until(() => evaluate('return document.querySelector("#settings-panel-updates [role=status]")?.textContent === "Tandem is up to date."'),
    'The updater did not confirm the installed release is current')
  assert.equal(await evaluate('return document.querySelector("#settings-panel-updates .settings-value").textContent'), manifest.version)
  await capture('updates-current')
  assert.equal(await evaluate(`return (async () => {
    const invoke = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args)
    if (await invoke('stremio_credential_read') !== null) return false
    const authKey = 'tandem-ci-credential-probe'
    let matches
    try {
      await invoke('stremio_credential_save', { authKey })
      matches = await invoke('stremio_credential_read') === authKey
    } finally {
      await invoke('stremio_credential_clear')
    }
    return matches && await invoke('stremio_credential_read') === null
  })()`), true, 'Windows Credential Manager can save, read, and clear the test entry')

  secondInstance = spawn(resolve('src-tauri/target/debug/tandem-desktop.exe'), ['tandem://join/TST123'], { stdio: 'inherit' })
  secondInstance.on('error', (error) => { startError = error })
  await until(() => evaluate('return document.querySelector("#room-code-input")?.value === "https://tandem.axolet.com/j/TST123"'),
    'The app did not open the Windows invite')
  await capture('invite')
} catch (error) {
  if (session) await capture('failure').catch(() => undefined)
  throw error
} finally {
  if (session) await request('', 'DELETE').catch(() => undefined)
  stop(secondInstance)
  stop(app)
  stop(driver)
}
