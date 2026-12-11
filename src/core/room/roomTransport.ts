export interface RoomTransport {
  send(text: string): boolean
  close(): void
}

export interface RoomTransportHandlers {
  open(): void
  message(text: string): void
  close(reason?: string): void
}

export interface RoomListener {
  address: string
  port: number
  close(): void
}

export interface RoomTransportFactory {
  relay(url: string, handlers: RoomTransportHandlers): RoomTransport
  connectLan(host: string, port: number, handlers: RoomTransportHandlers): RoomTransport
  hostLan(
    port: number,
    onPeer: (peer: RoomTransport, receive: (handlers: RoomTransportHandlers) => void) => void,
    onError?: (reason: string) => void,
  ): Promise<RoomListener>
}
