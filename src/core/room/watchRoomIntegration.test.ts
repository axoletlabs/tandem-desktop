import { createServer, connect } from 'node:net'
import type { Socket } from 'node:net'
import { expect, test } from 'vitest'
import { LineFramer } from './lineFramer'
import type { PlaybackSnapshot, RoomSession } from './roomModels'
import type {
  RoomListener,
  RoomTransport,
  RoomTransportFactory,
  RoomTransportHandlers,
} from './roomTransport'
import { WatchRoom } from './watchRoom'

/**
 * End-to-end LAN room over real loopback TCP: two WatchRoom instances, one listening, one
 * dialing 127.0.0.1. This is the same code path a desktop host uses on Wi-Fi.
 */
class LocalLanTransportFactory implements RoomTransportFactory {
  private readonly sockets = new Set<Socket>()

  relay(): RoomTransport {
    throw new Error('The relay is not used in LAN integration tests.')
  }

  connectLan(host: string, port: number, handlers: RoomTransportHandlers): RoomTransport {
    const socket = connect({ host, port })
    const sockets = this.sockets
    sockets.add(socket)
    socket.setNoDelay(true)
    let opened = false
    let ended = false
    const framer = new LineFramer((line) => handlers.message(line))

    const finish = (reason?: string) => {
      if (ended) return
      ended = true
      sockets.delete(socket)
      handlers.close(reason)
    }

    socket.on('connect', () => {
      opened = true
      handlers.open()
    })
    socket.on('data', (chunk) => framer.feed(chunk.toString()))
    socket.on('error', () => undefined)
    socket.on('close', () => finish(opened ? undefined : 'Could not reach the LAN host.'))

    return {
      send(text) {
        if (ended || !socket.writable) return false
        socket.write(`${text}\n`)
        return true
      },
      close() {
        if (ended) return
        ended = true
        sockets.delete(socket)
        socket.destroy()
      },
    }
  }

  hostLan(
    port: number,
    onPeer: (peer: RoomTransport, receive: (handlers: RoomTransportHandlers) => void) => void,
  ): Promise<RoomListener> {
    return new Promise<RoomListener>((resolve, reject) => {
      const sockets = this.sockets
      const server = createServer((socket) => {
        sockets.add(socket)
        socket.setNoDelay(true)
        let ended = false
        let handlers: RoomTransportHandlers | undefined
        const framer = new LineFramer((line) => {
          if (!ended) handlers?.message(line)
        })

        const transport: RoomTransport = {
          send(text) {
            if (ended || !socket.writable) return false
            socket.write(`${text}\n`)
            return true
          },
          close() {
            if (ended) return
            ended = true
            sockets.delete(socket)
            socket.destroy()
          },
        }

        const receive = (next: RoomTransportHandlers) => {
          handlers = next
          socket.on('data', (chunk) => framer.feed(chunk.toString()))
          socket.on('error', () => undefined)
          socket.on('close', () => {
            sockets.delete(socket)
            if (ended) return
            ended = true
            next.close()
          })
          next.open()
        }

        onPeer(transport, receive)
      })

      server.on('error', reject)
      server.listen(port, '127.0.0.1', () => {
        const address = server.address()
        const chosenPort = address && typeof address === 'object' ? address.port : port
        resolve({
          address: '127.0.0.1',
          port: chosenPort,
          close() {
            server.close()
          },
        })
      })
    })
  }
}

/** A relay socket driven by hand, so the guest clock model can be stepped deterministically. */
class FakeRelayTransportFactory implements RoomTransportFactory {
  handlers: RoomTransportHandlers | undefined
  sent: string[] = []
  closed = false

  relay(url: string, handlers: RoomTransportHandlers): RoomTransport {
    void url
    this.handlers = handlers
    return {
      send: (text) => {
        if (this.closed) return false
        this.sent.push(text)
        return true
      },
      close: () => {
        this.closed = true
      },
    }
  }

  connectLan(): RoomTransport {
    throw new Error('The fake relay does not dial LAN hosts.')
  }

  hostLan(): Promise<RoomListener> {
    throw new Error('The fake relay does not listen.')
  }
}

function snapshot(overrides: Partial<PlaybackSnapshot> = {}): PlaybackSnapshot {
  return {
    infoHash: '',
    fileIdx: 0,
    title: '',
    playing: false,
    position: 0,
    at: 0,
    end: false,
    trackers: [],
    buffering: false,
    seq: 0,
    ...overrides,
  }
}

async function waitFor<T>(label: string, read: () => T | undefined, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = read()
    if (value !== undefined) return value
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function live(room: WatchRoom): RoomSession | undefined {
  const session = room.getSession()
  return session.phase === 'live' ? session : undefined
}

test('hostAndGuestExchangeStateRequestsAndResults', async () => {
  const transport = new LocalLanTransportFactory()
  const host = new WatchRoom(transport)
  const guest = new WatchRoom(transport)
  try {
    await host.hostLocal('Ada', 0)
    const hostLive = await waitFor('host live', () => live(host))
    expect(hostLive.code).toHaveLength(6)
    expect(hostLive.port).toBeGreaterThan(0)

    guest.join({ code: hostLive.code, host: '127.0.0.1', port: hostLive.port }, 'Bo')
    const guestLive = await waitFor('guest live', () => live(guest))
    expect(guestLive.role).toBe('guest')

    const roster = await waitFor('roster', () => {
      const session = guest.getSession()
      return session.participants.length === 2 ? session : undefined
    })
    const self = roster.participants.find((participant) => participant.self)
    expect(self?.name).toBe('Bo')
    expect(roster.participants.some((participant) => participant.id === 'host' && participant.name === 'Ada')).toBe(true)

    host.broadcast(snapshot({ infoHash: 'abc123', fileIdx: 1, title: 'Film', playing: true, position: 42 }))
    const state = await waitFor('guest state', () =>
      guest.getSession().lastState?.infoHash === 'abc123' ? guest.getSession().lastState : undefined)
    expect(state?.fileIdx).toBe(1)
    expect(state?.position).toBe(42)
    expect(state?.playing).toBe(true)

    guest.request('pause')
    const request = await waitFor('host tray', () => host.getSession().requests[0])
    expect(request.kind).toBe('pause')

    host.resolve(request.id, true, 'ok')
    const result = await waitFor('guest result', () => guest.getSession().lastResult)
    expect(result.ok).toBe(true)
    expect(result.kind).toBe('pause')
    expect(result.message).toBe('ok')

    // A direct HTTPS source has no infoHash; the stream URL alone must still broadcast.
    host.broadcast(snapshot({
      title: 'Direct',
      playing: true,
      position: 7,
      streamUrl: 'https://example.test/movie.mp4',
    }))
    const direct = await waitFor('guest direct state', () => {
      const last = guest.getSession().lastState
      return last?.streamUrl === 'https://example.test/movie.mp4' ? last : undefined
    })
    expect(direct.infoHash).toBe('')
    expect(direct.position).toBe(7)

    host.kick(self!.id)
    const ended = await waitFor('guest kicked', () => {
      const session = guest.getSession()
      return session.phase === 'ended' ? session : undefined
    })
    expect(ended.message ?? '').toContain('removed')
  } finally {
    guest.close()
    host.close()
  }
})

test('hostLeaveEndsTheScreeningGracefully', async () => {
  const transport = new LocalLanTransportFactory()
  const host = new WatchRoom(transport)
  const guest = new WatchRoom(transport)
  try {
    await host.hostLocal('Ada', 0)
    const hostLive = await waitFor('host live', () => live(host))
    guest.join({ code: hostLive.code, host: '127.0.0.1', port: hostLive.port }, 'Bo')
    await waitFor('guest live', () => live(guest))

    host.leave()

    const ended = await waitFor('guest ended', () => {
      const session = guest.getSession()
      return session.phase === 'ended' ? session : undefined
    })
    expect(ended.message).toBe('The host ended the screening.')
  } finally {
    guest.close()
    host.close()
  }
})

test('bindingAnOccupiedPortReportsAnError', async () => {
  const transport = new LocalLanTransportFactory()
  const first = new WatchRoom(transport)
  const second = new WatchRoom(transport)
  try {
    await first.hostLocal('Ada', 0)
    const liveFirst = await waitFor('host live', () => live(first))

    await second.hostLocal('Other', liveFirst.port)
    const failed = await waitFor('port busy', () => {
      const session = second.getSession()
      return session.phase === 'error' ? session : undefined
    })
    expect(failed.message ?? '').toContain('already in use')
  } finally {
    second.close()
    first.close()
  }
})

test('guestClockDropsStaleFirstFrameAndOutOfOrderStates', () => {
  const now = 1_000_000
  const transport = new FakeRelayTransportFactory()
  const guest = new WatchRoom(transport, { clock: () => now })
  try {
    guest.join({ code: 'ABC123', port: 8987 }, 'Bo', 'wss://relay.test/relay')
    transport.handlers!.open()
    transport.handlers!.message('{"t":"room","code":"ABC123","selfId":"g1","selfName":"Bo"}')
    expect(guest.getSession().phase).toBe('live')

    // Before any clock sample exists, a playing frame older than 30 seconds is not trusted.
    transport.handlers!.message(JSON.stringify({
      t: 'state', infoHash: 'abc', title: 'Film', playing: true, position: 5, at: now - 30_001, seq: 1,
    }))
    expect(guest.getSession().lastState).toBeUndefined()

    transport.handlers!.message(JSON.stringify({
      t: 'state', infoHash: 'abc', title: 'Film', playing: true, position: 10, at: 998_000, seq: 3,
    }))
    expect(guest.getSession().lastState?.position).toBe(10)

    // The clock sample (host stamp 998s, local clock 1000s) is -2s; one second later the target
    // is 11s, not 13s.
    expect(guest.targetPosition(guest.getSession().lastState!, 1_001_000)).toBe(11)

    // A lower sequence number is a frame that arrived out of order.
    transport.handlers!.message(JSON.stringify({
      t: 'state', infoHash: 'abc', title: 'Film', playing: true, position: 15, at: 998_000, seq: 2,
    }))
    expect(guest.getSession().lastState?.position).toBe(10)

    // A new host session restarts at seq 1, which clears the watermark.
    transport.handlers!.message(JSON.stringify({
      t: 'state', infoHash: 'abc', title: 'Film', playing: true, position: 20, at: 998_000, seq: 1,
    }))
    expect(guest.getSession().lastState?.position).toBe(20)
  } finally {
    guest.close()
  }
})

test('hostLeaveEndsAHeldRelayRoomBeforeClosingTheSocket', () => {
  const transport = new FakeRelayTransportFactory()
  const host = new WatchRoom(transport)
  host.hostRelay('Ada', 'wss://relay.test/relay')
  transport.handlers!.open()
  transport.handlers!.message('{"t":"room","code":"ABC123"}')
  expect(host.getSession().phase).toBe('live')

  transport.sent = []
  host.leave()

  const frames = transport.sent.map((text) => JSON.parse(text) as Record<string, unknown>)
  expect(frames).toContainEqual({ t: 'state', playing: false, end: true })
  expect(transport.closed).toBe(true)
})
