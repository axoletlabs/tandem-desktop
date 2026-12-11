import { describe, expect, it } from 'vitest'

import {
  StremioLinkPollPolicy,
  awaitLinkApproval,
  linkFirstDelayMs,
  linkRepeatDelayMs,
  linkTimeoutMessage,
  type StremioLinkRead,
} from './stremioLink'

/** A clock that only moves when `awaitLinkApproval` asks it to wait. */
function fakeClock() {
  let now = 0
  const pauses: number[] = []
  const delay = (ms: number): Promise<void> => {
    pauses.push(ms)
    now += ms
    return Promise.resolve()
  }
  return { delay, now: () => now, pauses }
}

const pending = (): StremioLinkRead => ({ status: 'pending' })
const approved = (key: string): StremioLinkRead => ({ status: 'authKey', key })

describe('StremioLinkPollPolicy', () => {
  it('firstReadComesAfterTwoAndAHalfSecondsThenEveryFive', () => {
    const policy = new StremioLinkPollPolicy()
    expect(policy.delayBefore(0)).toBe(linkFirstDelayMs)
    expect(policy.delayBefore(1)).toBe(linkRepeatDelayMs)
    expect(policy.delayBefore(9)).toBe(linkRepeatDelayMs)
    expect(linkFirstDelayMs).toBe(2_500)
    expect(linkRepeatDelayMs).toBe(5_000)
    expect(policy.timeoutMs).toBe(5 * 60_000)
  })
})

describe('awaitLinkApproval', () => {
  it('returnsTheSessionKeyWhenStremioApproves', async () => {
    const clock = fakeClock()
    let reads = 0

    const result = await awaitLinkApproval(
      '9NSA',
      () => {
        reads += 1
        return Promise.resolve(reads < 3 ? pending() : approved('session-key'))
      },
      { delay: clock.delay },
    )

    expect(result).toEqual(approved('session-key'))
    // Two pending reads at 2.5 s and 5 s, then the key on the third read.
    expect(reads).toBe(3)
    expect(clock.now()).toBe(12_500)
    expect(clock.pauses).toEqual([2_500, 5_000, 5_000])
  })

  it('givesUpAfterFiveMinutesWithReadableCopy', async () => {
    const clock = fakeClock()
    let reads = 0

    const result = await awaitLinkApproval(
      '9NSA',
      () => {
        reads += 1
        return Promise.resolve(pending())
      },
      { delay: clock.delay },
    )

    expect(result).toEqual({ status: 'failed', message: linkTimeoutMessage })
    // The last read lands just inside the five-minute window; the next pause would pass it.
    expect(clock.now()).toBeGreaterThanOrEqual(295_000)
    expect(clock.now()).toBeLessThanOrEqual(305_000)
    expect(reads).toBeGreaterThan(1)
  })

  it('aFinalErrorStopsTheWait', async () => {
    let reads = 0

    const result = await awaitLinkApproval('9NSA', () => {
      reads += 1
      return Promise.resolve({ status: 'failed', message: "Stremio couldn't confirm this sign-in." })
    }, { delay: fakeClock().delay })

    expect(result).toEqual({
      status: 'failed',
      message: "Stremio couldn't confirm this sign-in.",
    })
    expect(reads).toBe(1)
  })

  it('oneUnreachableReadDoesNotEndTheWait', async () => {
    let reads = 0

    const result = await awaitLinkApproval('9NSA', () => {
      reads += 1
      return Promise.resolve(
        reads === 1
          ? { status: 'unreachable', message: "Couldn't reach Stremio." }
          : approved('session-key'),
      )
    }, { delay: fakeClock().delay })

    expect(result).toEqual(approved('session-key'))
    expect(reads).toBe(2)
  })

  it('threeUnreachableReadsInARowFailWithTheReadableMessage', async () => {
    let reads = 0

    const result = await awaitLinkApproval('9NSA', () => {
      reads += 1
      return Promise.resolve({
        status: 'unreachable',
        message: "Couldn't reach Stremio. Check your connection and try again.",
      })
    }, { delay: fakeClock().delay })

    expect(result).toEqual({
      status: 'failed',
      message: "Couldn't reach Stremio. Check your connection and try again.",
    })
    expect(reads).toBe(3)
  })

  it('anAnsweredReadResetsTheUnreachableCount', async () => {
    const script: StremioLinkRead[] = [
      { status: 'unreachable', message: 'dropped' },
      { status: 'unreachable', message: 'dropped' },
      pending(),
      { status: 'unreachable', message: 'dropped' },
      { status: 'unreachable', message: 'dropped' },
      approved('session-key'),
    ]
    let index = 0

    const result = await awaitLinkApproval(
      '9NSA',
      () => Promise.resolve(script[index++] ?? pending()),
      { delay: fakeClock().delay },
    )

    expect(result).toEqual(approved('session-key'))
    expect(index).toBe(6)
  })

  it('passesTheSignalToTheRead', async () => {
    const controller = new AbortController()
    let seen: AbortSignal | undefined

    await awaitLinkApproval(
      '9NSA',
      (_code, signal) => {
        seen = signal
        return Promise.resolve(approved('session-key'))
      },
      { delay: fakeClock().delay, signal: controller.signal },
    )

    expect(seen).toBe(controller.signal)
  })

  it('cancellationPropagatesInsteadOfBecomingAFailure', async () => {
    const controller = new AbortController()
    const waiting = awaitLinkApproval(
      '9NSA',
      () => Promise.resolve(pending()),
      { signal: controller.signal },
    )

    controller.abort()

    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('doesNotReadAtAllWhenTheSignalIsAlreadyAborted', async () => {
    const controller = new AbortController()
    controller.abort()
    let reads = 0

    const waiting = awaitLinkApproval(
      '9NSA',
      () => {
        reads += 1
        return Promise.resolve(pending())
      },
      { signal: controller.signal },
    )

    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
    expect(reads).toBe(0)
  })
})
