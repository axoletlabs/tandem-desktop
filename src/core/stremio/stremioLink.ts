/**
 * One password-free sign-in attempt from Stremio's Link API, the flow the official Stremio
 * clients use. Nobody types a Stremio password in Tandem: the user approves [link] on Stremio's
 * own site and Tandem reads back the session key.
 *
 * `code` is the short code from the create call, `link` the https page that approves it and
 * `qrcode` the PNG Stremio renders for the same page. Tandem draws its own QR from `link`.
 */
export type StremioLink = {
  code: string
  link: string
  qrcode: string
}

/** The answer to one read of a link sign-in. */
export type StremioLinkRead =
  /** Stremio knows the code but nobody has approved it yet (API error 101). */
  | { status: 'pending' }
  /** Somebody approved the code; this is the session key to sign in with. */
  | { status: 'authKey'; key: string }
  /** Stremio didn't answer, or answered with something that isn't its API. Worth retrying. */
  | { status: 'unreachable'; message: string }
  /** A real API answer, already worded for the account sheet. The code is dead or refused. */
  | { status: 'failed'; message: string }

export const linkFirstDelayMs = 2_500
export const linkRepeatDelayMs = 5_000
export const linkTimeoutMs = 5 * 60_000
export const linkTimeoutMessage = 'Stremio never confirmed this sign-in. Try again.'

/** How many reads in a row may fail to reach Stremio before the wait gives up. */
export const maxUnreachableReads = 3

/**
 * How often a waiting link sign-in is read: every 2.5 s at first so a quick approval lands
 * almost at once, then every 5 s to stay gentle on Stremio, and never longer than five minutes.
 * Pure, so the rhythm is testable without a clock or a network.
 */
export class StremioLinkPollPolicy {
  readonly firstDelayMs: number
  readonly repeatDelayMs: number
  readonly timeoutMs: number

  constructor(
    firstDelayMs: number = linkFirstDelayMs,
    repeatDelayMs: number = linkRepeatDelayMs,
    timeoutMs: number = linkTimeoutMs,
  ) {
    this.firstDelayMs = firstDelayMs
    this.repeatDelayMs = repeatDelayMs
    this.timeoutMs = timeoutMs
  }

  /** How long to wait before read number `attempt`, counting from zero. */
  delayBefore(attempt: number): number {
    return attempt <= 0 ? this.firstDelayMs : this.repeatDelayMs
  }

  /** True once the waits alone have used up the whole window. */
  timedOut(waitedMs: number): boolean {
    return waitedMs >= this.timeoutMs
  }
}

/** Reads `code` and says whether Stremio approved it. Throwing is treated as unreachable. */
export type ReadLinkApproval = (code: string, signal?: AbortSignal) => Promise<StremioLinkRead>

export type LinkApprovalOptions = {
  policy?: StremioLinkPollPolicy
  /** Injectable so the five-minute window can be tested without waiting five minutes. */
  delay?: (ms: number, signal?: AbortSignal) => Promise<void>
  signal?: AbortSignal
}

function abortError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason
  return reason instanceof Error ? reason : new DOMException('This operation was aborted', 'AbortError')
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) return Promise.reject(abortError(signal))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError(signal))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Reads `code` until Stremio approves it, refuses it, or the five-minute window closes.
 *
 * A read that never reached Stremio is not an answer: a dropped request must not throw away a
 * code the user may be approving right now, so up to `maxUnreachableReads` in a row are retried
 * and any answered read resets the count. A real API error stays final.
 *
 * Cancellation belongs to the caller: it arrives as the abort reason from `delay` and is never
 * caught here, so closing the sign-in sheet stops the wait at once.
 */
export async function awaitLinkApproval(
  code: string,
  read: ReadLinkApproval,
  options: LinkApprovalOptions = {},
): Promise<StremioLinkRead> {
  const policy = options.policy ?? new StremioLinkPollPolicy()
  const delay = options.delay ?? abortableDelay
  const signal = options.signal
  let waitedMs = 0
  let attempt = 0
  let unreachable = 0
  for (;;) {
    const pause = policy.delayBefore(attempt)
    waitedMs += pause
    if (policy.timedOut(waitedMs)) {
      return { status: 'failed', message: linkTimeoutMessage }
    }
    await delay(pause, signal)
    const result = await read(code, signal)
    switch (result.status) {
      case 'pending':
        unreachable = 0
        attempt += 1
        break
      case 'unreachable':
        unreachable += 1
        if (unreachable >= maxUnreachableReads) {
          return { status: 'failed', message: result.message }
        }
        attempt += 1
        break
      case 'authKey':
      case 'failed':
        return result
    }
  }
}
