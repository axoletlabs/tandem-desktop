import { afterEach, expect, test, vi } from 'vitest'
import { openRelay } from './roomTransport'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function network(online: boolean) {
  const events = new EventTarget()
  const handlers = { open: vi.fn(), message: vi.fn(), close: vi.fn() }
  class Socket extends EventTarget {
    static latest: Socket
    close = vi.fn()
    constructor() {
      super()
      Socket.latest = this
    }
  }
  vi.stubGlobal('navigator', { onLine: online })
  vi.stubGlobal('WebSocket', Socket)
  vi.stubGlobal('window', events)
  const relay = openRelay('wss://example.test/relay', handlers)
  return { relay, events, handlers, socket: Socket.latest }
}

test('offline ends an established relay attempt once even if the socket closes later', () => {
  const { events, handlers, socket, relay } = network(true)
  socket.dispatchEvent(new Event('open'))
  events.dispatchEvent(new Event('offline'))
  expect(socket.close).toHaveBeenCalledOnce()
  expect(handlers.close).toHaveBeenCalledOnce()
  socket.dispatchEvent(new Event('close'))
  expect(handlers.close).toHaveBeenCalledOnce()
  expect(relay.send('ignored')).toBe(false)
})

test('leaving a room removes its offline listener', () => {
  const { relay, events, handlers, socket } = network(true)
  relay.close()
  events.dispatchEvent(new Event('offline'))
  expect(socket.close).toHaveBeenCalledOnce()
  expect(handlers.close).not.toHaveBeenCalled()
})

test('retrying offline reports failure without opening a socket and can be cancelled', () => {
  vi.useFakeTimers()
  const first = network(false)
  const cancelled = network(false)
  cancelled.relay.close()
  vi.runAllTimers()
  expect(first.socket).toBeUndefined()
  expect(first.handlers.close).toHaveBeenCalledOnce()
  expect(cancelled.handlers.close).not.toHaveBeenCalled()
})
