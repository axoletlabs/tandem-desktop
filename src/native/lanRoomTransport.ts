import { Channel, invoke } from '@tauri-apps/api/core'
import { maxFrameChars } from '../core/room/roomProtocol'
import type { RoomTransport, RoomTransportFactory, RoomTransportHandlers } from '../core/room/roomTransport'
import { openRelay } from './roomTransport'

type SocketEvent =
  | { event: 'open'; id: number }
  | { event: 'message'; id: number; text: string }
  | { event: 'close'; id: number; reason: string | null }

type ListenerEvent = SocketEvent | { event: 'listener_error'; reason: string }
let stopping = Promise.resolve<unknown>(undefined)

interface ListenerInfo {
  id: number
  address: string | null
  port: number
}

function nativeSocket(initialId?: number) {
  let id = initialId
  let closed = false
  let handlers: RoomTransportHandlers | undefined
  let writes = Promise.resolve()

  function finish(reason?: string) {
    if (closed) return
    closed = true
    if (id !== undefined) void invoke('room_socket_close', { id }).catch(() => undefined)
    handlers?.close(reason)
  }

  const transport: RoomTransport = {
    send(text) {
      if (closed || id === undefined || text.length > maxFrameChars) return false
      const socketId = id
      writes = writes.then(() => invoke<void>('room_socket_send', { id: socketId, text }))
        .catch(() => finish('The LAN connection dropped.'))
      return true
    },
    close() {
      if (closed) return
      closed = true
      const socketId = id
      if (socketId !== undefined) {
        void writes.then(() => invoke('room_socket_close', { id: socketId })).catch(() => undefined)
      }
    },
  }

  return {
    transport,
    attach(next: RoomTransportHandlers) { handlers = next },
    notify(event: SocketEvent) {
      if (event.event === 'open') {
        id = event.id
        if (closed) void invoke('room_socket_close', { id }).catch(() => undefined)
        else handlers?.open()
      } else if (event.event === 'close') {
        finish(event.reason ?? undefined)
      } else if (!closed) {
        handlers?.message(event.text)
      }
    },
    finish,
  }
}

export const tauriRoomTransport: RoomTransportFactory = {
  relay: openRelay,
  connectLan(host, port, handlers) {
    const peer = nativeSocket()
    peer.attach(handlers)
    const events = new Channel<SocketEvent>((event) => peer.notify(event))
    void invoke('room_socket_connect', { host, port, events }).catch((error: unknown) =>
      peer.finish(typeof error === 'string' ? error : 'Could not reach the LAN host.'))
    return peer.transport
  },
  async hostLan(port, onPeer, onError) {
    await stopping
    const peers = new Map<number, ReturnType<typeof nativeSocket>>()
    const pending: ListenerEvent[] = []
    let ready = false
    let stopped = false

    function deliver(event: ListenerEvent) {
      if (event.event === 'listener_error') {
        if (!stopped) onError?.(event.reason)
        return
      }
      if (event.event === 'open') {
        if (stopped) {
          void invoke('room_socket_close', { id: event.id }).catch(() => undefined)
          return
        }
        const peer = nativeSocket(event.id)
        peers.set(event.id, peer)
        try {
          onPeer(peer.transport, (handlers) => peer.attach(handlers))
        } catch {
          peer.transport.close()
          peers.delete(event.id)
          return
        }
      }
      peers.get(event.id)?.notify(event)
      if (event.event === 'close') peers.delete(event.id)
    }

    const events = new Channel<ListenerEvent>((event) => {
      if (ready) deliver(event)
      else pending.push(event)
    })
    const listener = await invoke<ListenerInfo>('room_socket_listen', { port, events })
    setTimeout(() => {
      ready = true
      for (const event of pending.splice(0)) deliver(event)
    }, 0)
    return {
      address: listener.address ?? '',
      port: listener.port,
      close() {
        if (stopped) return
        stopped = true
        stopping = stopping.then(() => invoke('room_socket_stop_listener', { id: listener.id })).catch(() => undefined)
      },
    }
  },
}
