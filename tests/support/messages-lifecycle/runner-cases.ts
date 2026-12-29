/**
 * What every Messages runner promises (docs/specs/MESSAGES_RUNNER_LIFECYCLE.md, ADEV-1474). A
 * runner passes these through a thin adapter that starts it with a scripted agent.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeMessagesServer } from './fake-server'

/** The agent behind a runner. It rejects when it is stopped. `change` uses a tool that changes a task. */
export type Script = (stop: AbortSignal, change: () => Promise<unknown>) => Promise<string>

export interface RunnerKit {
  /** Start one runner. `stopped` resolves once it has shut down. */
  start(server: FakeMessagesServer, name: string, agent: Script): { stop(): void; stopped: Promise<void> }
  /** The longest before it asks its agent again about a message it gave back. */
  retryAfterMs: number
}

const UNTIL_STOPPED = 'works until stopped'
type Answer = string | Error | { text: string; afterMs: number }
type Step = Answer | { changesThen: Answer }

/** An agent giving these answers in order. */
export function scripted(...steps: Step[]) {
  const agent = {
    asked: 0,
    stopped: 0,
    async run(stop: AbortSignal, change: () => Promise<unknown>): Promise<string> {
      agent.asked++
      let step = steps.shift()
      if (step === undefined) throw new Error('asked more often than the test expects')
      if (typeof step === 'object' && 'changesThen' in step) {
        await change()
        step = step.changesThen
      }
      if (step instanceof Error) throw step
      return new Promise<string>((resolve, reject) => {
        const end = () => {
          agent.stopped++
          reject(new Error('stopped'))
        }
        if (stop.aborted) return end()
        stop.addEventListener('abort', end, { once: true })
        if (step === UNTIL_STOPPED) return
        const finish = (text: string) => {
          stop.removeEventListener('abort', end)
          resolve(text)
        }
        if (typeof step === 'string') finish(step)
        else setTimeout(() => finish(step.text), step.afterMs)
      })
    },
  }
  return agent
}
scripted.untilStopped = UNTIL_STOPPED

/** Fake time, a new server for each test, and runners that are all stopped after it. */
export function lifecycleBench(kit: RunnerKit) {
  let running: Array<ReturnType<RunnerKit['start']>> = []
  const bench = {
    server: new FakeMessagesServer(),
    pass: async (ms = 0) => {
      await vi.advanceTimersByTimeAsync(ms)
    },
    start(name: string, agent: { run: Script }) {
      const runner = kit.start(bench.server, name, agent.run)
      running.push(runner)
      return runner
    },
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-01-05T09:00:00Z') })
    // The real one does not follow the fake clock.
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      const timer = new AbortController()
      setTimeout(() => timer.abort(new DOMException('timed out', 'TimeoutError')), ms)
      return timer.signal
    })
    bench.server = new FakeMessagesServer()
    running = []
  })
  afterEach(async () => {
    for (const runner of running) runner.stop()
    await bench.pass(120_000)
    await Promise.all(running.map(runner => runner.stopped))
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  return bench
}

export function describeRunnerLifecycle(name: string, kit: RunnerKit) {
  describe(`the Messages runner lifecycle: ${name} (ADEV-1474)`, () => {
    const bench = lifecycleBench(kit)
    const { pass, start } = bench

    it('claims a message before asking its agent, so two runners give one answer', async () => {
      const messageId = await bench.server.waiting()
      const [first, second] = [scripted('Two things.'), scripted('Two things.')]
      start('first', first)
      start('second', second)
      await pass(120_000)
      expect(first.asked + second.asked).toBe(1)
      expect(await bench.server.replies(messageId)).toEqual(['Two things.'])
    })

    it('renews its claim for as long as the agent works, so nobody else takes the message', async () => {
      const messageId = await bench.server.waiting()
      const other = scripted()
      start('first', scripted({ text: 'Done.', afterMs: 200_000 }))
      await pass(1_000)
      start('second', other)
      await pass(205_000)
      expect(bench.server.accepted('heartbeat').length).toBeGreaterThanOrEqual(9)
      expect(other.asked).toBe(0)
      expect(await bench.server.replies(messageId)).toEqual(['Done.'])
    })

    it('goes on when a renewal does not get through', async () => {
      const messageId = await bench.server.waiting()
      const agent = scripted({ text: 'Done.', afterMs: 70_000 })
      bench.server.faults.push({ action: 'heartbeat', refuse: 503 }, { action: 'heartbeat', lost: true })
      start('first', agent)
      await pass(75_000)
      expect([agent.asked, agent.stopped]).toEqual([1, 0])
      expect(await bench.server.replies(messageId)).toEqual(['Done.'])
    })

    it.each([
      ['the claim was lost', 409],
      ['the message was withdrawn', 404],
      ['Astrid refuses the runner', 403],
    ])('stops its agent and says nothing when a renewal shows that %s', async (_why, status) => {
      const messageId = await bench.server.waiting()
      const agent = scripted(scripted.untilStopped)
      start('first', agent)
      await pass(1_000)
      if (status === 404) await bench.server.withdraw(messageId)
      else bench.server.faults.push({ action: 'heartbeat', refuse: status })
      await pass(20_000)
      expect(bench.server.tried('heartbeat').map(call => call.status)).toEqual([status])
      expect([agent.asked, agent.stopped]).toEqual([1, 1])
      expect(bench.server.tried('reply')).toEqual([])
    })

    it('never asks its agent about a message withdrawn before the claim', async () => {
      const messageId = await bench.server.waiting()
      bench.server.before = ({ action }) => {
        if (action === 'claim') void bench.server.withdraw(messageId)
      }
      const agent = scripted()
      start('first', agent)
      await pass(60_000)
      expect(bench.server.tried('claim').map(call => call.status)).toEqual([404])
      expect(agent.asked).toBe(0)
    })

    it('gives the message back after a passing error, and answers it the next time', async () => {
      const messageId = await bench.server.waiting()
      const agent = scripted(new Error('overloaded'), 'Two things.')
      start('first', agent)
      await pass(1_000)
      expect(bench.server.accepted('release')).toHaveLength(1)
      expect(await bench.server.replies(messageId)).toEqual([])
      await pass(kit.retryAfterMs)
      expect(agent.asked).toBe(2)
      expect(await bench.server.replies(messageId)).toEqual(['Two things.'])
    })

    it('says so after the second failure, without the error, and stops trying', async () => {
      const messageId = await bench.server.waiting()
      const agent = scripted(new Error('secret path /Users/x'), new Error('secret path /Users/x'))
      start('first', agent)
      await pass(kit.retryAfterMs + 300_000)
      expect(agent.asked).toBe(2)
      const replies = await bench.server.replies(messageId)
      expect(replies).toHaveLength(1)
      expect(replies[0]).not.toContain('/Users/x')
    })

    it.each([
      ['fails', new Error('overloaded')],
      ['takes too long', scripted.untilStopped],
    ])('does not ask again when its agent changed a task and then %s, but says so (ADEV-1485)', async (_how, end) => {
      const messageId = await bench.server.waiting()
      const agent = scripted({ changesThen: end })
      start('first', agent)
      await pass(10 * 60_000 + kit.retryAfterMs)
      expect(agent.asked).toBe(1)
      expect(bench.server.tried('release')).toEqual([])
      expect(await bench.server.replies(messageId)).toEqual([expect.stringContaining('may have changed some of your tasks')])
    })

    it('says so when it shuts down after its agent changed a task, so no other runner starts again (ADEV-1485)', async () => {
      const messageId = await bench.server.waiting()
      const first = start('first', scripted({ changesThen: scripted.untilStopped }))
      await pass(1_000)
      first.stop()
      await pass()
      await first.stopped
      const other = scripted()
      start('second', other)
      await pass(kit.retryAfterMs)
      expect(other.asked).toBe(0)
      expect(await bench.server.replies(messageId)).toEqual([expect.stringContaining('may have changed some of your tasks')])
    })

    it('gives an unfinished message back when it shuts down, and another runner answers it', async () => {
      const messageId = await bench.server.waiting()
      const agent = scripted(scripted.untilStopped)
      const first = start('first', agent)
      await pass(1_000)
      first.stop()
      await pass()
      await first.stopped
      expect(agent.stopped).toBe(1)
      expect(bench.server.accepted('release')).toHaveLength(1)
      start('second', scripted('From the second.'))
      await pass(1_000)
      expect(await bench.server.replies(messageId)).toEqual(['From the second.'])
    })

    it('gives a message back when it is told to stop during the claim', async () => {
      const messageId = await bench.server.waiting()
      bench.server.before = ({ action }) => {
        if (action === 'claim') first.stop()
      }
      const first = start('first', scripted(scripted.untilStopped))
      await pass(1_000)
      await first.stopped
      expect(bench.server.accepted('claim')).toHaveLength(1)
      expect(bench.server.isWaiting(messageId)).toBe(true)
      expect(bench.server.tried('reply')).toEqual([])
    })

    it('sends the same answer again when it cannot tell whether it arrived, without asking twice', async () => {
      const messageId = await bench.server.waiting()
      const agent = scripted('Two things.')
      bench.server.faults.push({ action: 'reply', refuse: 503 }, { action: 'reply', lost: true })
      start('first', agent)
      await pass(120_000)
      expect(bench.server.tried('reply').map(call => call.status)).toEqual([503, 201, 200])
      expect(agent.asked).toBe(1)
      expect(await bench.server.replies(messageId)).toEqual(['Two things.'])
    })

    it('gives the message back when its answer cannot be delivered', async () => {
      const messageId = await bench.server.waiting()
      for (let i = 0; i < 5; i++) bench.server.faults.push({ action: 'reply', refuse: 503 })
      start('first', scripted('Two things.', 'Two things.'))
      await pass(35_000)
      expect(bench.server.accepted('release')).toHaveLength(1)
      await pass(kit.retryAfterMs)
      expect(await bench.server.replies(messageId)).toEqual(['Two things.'])
    })

    it('gives the message back without delay when it shuts down and its answer cannot be delivered', async () => {
      const messageId = await bench.server.waiting()
      for (let i = 0; i < 5; i++) bench.server.faults.push({ action: 'reply', refuse: 503 })
      const first = start('first', scripted('Two things.'))
      await pass(500)
      first.stop()
      await pass(1_000)
      expect(bench.server.accepted('release')).toHaveLength(1)
      expect(bench.server.isWaiting(messageId)).toBe(true)
    })
  })
}
