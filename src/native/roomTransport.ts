import { maxFrameChars } from '../core/room/roomProtocol'
import type { RoomTransport, RoomTransportFactory, RoomTransportHandlers } from '../core/room/roomTransport'

const relayFailure = 'Could not reach the relay. Check your connection.'
const lanUnavailable = 'LAN rooms need Tandem for Windows.'

export function openRelay(url: string, handlers: RoomTransportHandlers): RoomTransport {
  let socket: WebSocket
  try {
    // Let WatchRoom apply its existing retry window while offline. Chrome
    // can keep an established socket open after reporting network loss.
    if (navigator.onLine === false) throw new Error(relayFailure)
    socket = new WebSocket(url)
  } catch {
    const report = setTimeout(() => handlers.close(relayFailure), 0)
    return { send: () => false, close: () => clearTimeout(report) }
  }
  let closing = false
  let failed = false

  const offline = () => {
    if (closing) return
    closing = true
    socket.close()
    handlers.close(relayFailure)
  }
  window.addEventListener('offline', offline, { once: true })
  socket.addEventListener('open', () => { if (!closing) handlers.open() })
  socket.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (!closing && typeof event.data === 'string' && event.data.length <= maxFrameChars) {
      handlers.message(event.data)
    }
  })
  socket.addEventListener('error', () => { failed = true })
  socket.addEventListener('close', (event) => {
    window.removeEventListener('offline', offline)
    if (!closing) handlers.close(failed || event.code === 1006 ? relayFailure : undefined)
  })

  return {
    send(text) {
      if (closing || socket.readyState !== WebSocket.OPEN || text.length > maxFrameChars
        || socket.bufferedAmount > maxFrameChars * 4) return false
      socket.send(text)
      return true
    },
    close() {
      if (closing) return
      closing = true
      window.removeEventListener('offline', offline)
      socket.close()
    },
  }
}

export const browserRoomTransport: RoomTransportFactory = {
  relay: openRelay,
  connectLan(_host, _port, handlers) {
    const report = setTimeout(() => handlers.close(lanUnavailable), 0)
    return { send: () => false, close: () => clearTimeout(report) }
  },
  hostLan: () => Promise.reject(new Error(lanUnavailable)),
}
