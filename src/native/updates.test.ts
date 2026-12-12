import { afterEach, expect, test, vi } from 'vitest'
import { DesktopUpdates } from './updates'
import type { UpdateBridge } from './updates'

function setup() {
  vi.useFakeTimers()
  const store = new Map<string, string>()
  const bridge = {
    prepare: vi.fn<UpdateBridge['prepare']>().mockResolvedValue(null),
    install: vi.fn<UpdateBridge['install']>().mockResolvedValue(undefined),
    discard: vi.fn<UpdateBridge['discard']>().mockResolvedValue(undefined),
  }
  const open = () => new DesktopUpdates(bridge, {
    get: (name) => store.get(name) ?? null,
    set: (name, value) => store.set(name, value),
    remove: (name) => store.delete(name),
  })
  return { bridge, open, updates: open() }
}

afterEach(() => { vi.useRealTimers() })

test('quiet checks start after Discover, wait for the room to close and recur every four hours', async () => {
  const { updates, bridge } = setup()
  updates.start()
  await vi.advanceTimersByTimeAsync(4999)
  updates.setBusy(true)
  await vi.advanceTimersByTimeAsync(1)
  expect(bridge.prepare).not.toHaveBeenCalled()
  updates.setBusy(false)
  await vi.advanceTimersByTimeAsync(0)
  expect(updates.snapshot().phase).toBe('current')
  await vi.advanceTimersByTimeAsync(4 * 3_600_000)
  expect(bridge.prepare).toHaveBeenCalledTimes(2)
})

test('starting playback cancels work and late native results cannot replace a new download', async () => {
  const { updates, bridge } = setup()
  let finish: (version: string) => void = () => {}
  const pending = new Promise<string>((resolve) => { finish = resolve })
  bridge.prepare.mockReturnValueOnce(pending)
  const checking = updates.check()
  const progress = bridge.prepare.mock.calls[0][2]
  progress({ received: 30, total: 70, version: '0.2.0', verifying: false })
  expect(updates.snapshot()).toMatchObject({ phase: 'downloading', received: 30, total: 70 })
  updates.setBusy(true)
  expect(bridge.discard).toHaveBeenCalledWith(1)
  bridge.prepare.mockResolvedValueOnce('0.2.1')
  updates.setBusy(false)
  progress({ received: 70, total: 70, version: '0.2.0', verifying: true })
  finish('0.2.0')
  await checking
  expect(updates.snapshot()).toEqual({ phase: 'ready', version: '0.2.1' })
  updates.setBusy(true)
  await updates.restart()
  expect(bridge.install).not.toHaveBeenCalled()
  updates.setBusy(false)
  await updates.restart()
  expect(bridge.install).toHaveBeenCalledOnce()
})

test('Later discards the package and skips only that version on the next launch', async () => {
  const { updates, open, bridge } = setup()
  bridge.prepare.mockResolvedValueOnce('0.2.0')
  await updates.check()
  updates.later()
  expect(bridge.discard).toHaveBeenCalledOnce()
  const reopened = open()
  await reopened.check(false)
  expect(bridge.prepare).toHaveBeenLastCalledWith(1, '0.2.0', expect.any(Function))
  expect(reopened.snapshot().phase).toBe('later')
  bridge.prepare.mockResolvedValueOnce('0.2.0')
  await reopened.check()
  expect(bridge.prepare).toHaveBeenLastCalledWith(2, null, expect.any(Function))
  expect(reopened.snapshot().phase).toBe('ready')
})

test('a verification or install error leaves no pending restart and a later check can succeed', async () => {
  const { updates, bridge } = setup()
  bridge.prepare.mockRejectedValueOnce(new Error('signature'))
  await updates.check()
  expect(updates.snapshot().phase).toBe('error')
  await updates.restart()
  expect(bridge.install).not.toHaveBeenCalled()
  bridge.prepare.mockResolvedValue('0.2.0')
  await updates.check()
  bridge.install.mockRejectedValueOnce(new Error('launch'))
  await updates.restart()
  expect(bridge.discard).toHaveBeenCalledTimes(2)
  expect(updates.snapshot().phase).toBe('error')
  await updates.check()
  expect(updates.snapshot().phase).toBe('ready')
})
