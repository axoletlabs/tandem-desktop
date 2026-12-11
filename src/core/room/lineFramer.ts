import { maxFrameChars } from './roomProtocol'

/** One newline-delimited LAN frame at a time, keeping only the tail of an overflowing buffer. */
export class LineFramer {
  private buffer = ''

  constructor(private readonly onFrame: (frame: string) => void, private readonly maxBuffer = maxFrameChars) {
    if (!Number.isSafeInteger(maxBuffer) || maxBuffer <= 0) throw new RangeError('Invalid room buffer size')
  }

  feed(chunk: string): void {
    if (!chunk) return
    this.buffer = (this.buffer + chunk).slice(-this.maxBuffer)
    let newline = this.buffer.indexOf('\n')
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline).trim()
      this.buffer = this.buffer.slice(newline + 1)
      if (line) this.onFrame(line)
      newline = this.buffer.indexOf('\n')
    }
  }

  reset(): void {
    this.buffer = ''
  }
}
