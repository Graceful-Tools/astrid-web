/** ADEV-449: the heartbeat sidecar renews while its run lives and stops with it. */
import { describe, expect, it, vi } from 'vitest'
import { runHeartbeatLoop } from '../../scripts/lib/heartbeat-loop'

describe('heartbeat sidecar loop (ADEV-449)', () => {
  it('ticks every interval until the watched process is gone', async () => {
    const alive = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false)
    const tick = vi.fn().mockResolvedValue(undefined)
    const sleep = vi.fn().mockResolvedValue(undefined)
    const ticks = await runHeartbeatLoop({ tick, alive, sleep, untilPid: 42, intervalSeconds: 300 })
    expect(ticks).toBe(2)
    expect(sleep).toHaveBeenCalledWith(300_000)
    expect(alive).toHaveBeenCalledWith(42)
  })

  it('does not tick for a run that is already dead, so no lease is renewed after the kill', async () => {
    const tick = vi.fn()
    expect(await runHeartbeatLoop({ tick, alive: () => false, sleep: async () => {}, untilPid: 7 })).toBe(0)
    expect(tick).not.toHaveBeenCalled()
  })

  it('survives a failing tick', async () => {
    const tick = vi.fn().mockRejectedValueOnce(new Error('HTTP 500')).mockResolvedValue(undefined)
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await runHeartbeatLoop({ tick, sleep: async () => {}, maxTicks: 2 })).toBe(2)
    expect(tick).toHaveBeenCalledTimes(2)
    err.mockRestore()
  })
})

describe('heartbeat sidecar between ticks (ADEV-1311)', () => {
  it('runs the quick step every 20 seconds and keeps the slow tick at its interval', async () => {
    let clock = 0
    const ticksAt: number[] = []
    const quickAt: number[] = []
    await runHeartbeatLoop({
      tick: async () => { ticksAt.push(clock) },
      quick: async () => { quickAt.push(clock); return false },
      sleep: async ms => { clock += ms / 1000 },
      intervalSeconds: 60, maxTicks: 2,
    })
    expect(ticksAt).toEqual([0, 60])
    expect(quickAt).toEqual([20, 40])
  })

  it('ticks early when the quick step asks, as when this session has just claimed', async () => {
    let clock = 0
    const ticksAt: number[] = []
    await runHeartbeatLoop({
      tick: async () => { ticksAt.push(clock) },
      quick: async () => true,
      sleep: async ms => { clock += ms / 1000 },
      intervalSeconds: 300, maxTicks: 2,
    })
    expect(ticksAt).toEqual([0, 20])
  })

  it('stops between ticks once the watched process is gone', async () => {
    const quick = vi.fn().mockResolvedValue(false)
    const alive = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
    expect(await runHeartbeatLoop({ tick: async () => {}, quick, alive, sleep: async () => {}, untilPid: 7 })).toBe(1)
    expect(quick).not.toHaveBeenCalled()
  })
})
