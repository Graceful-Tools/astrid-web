/**
 * ADEV-1474: `astrid-agent chat` (a person's own computer) and deploy/messages-agent (a
 * deployment's service) keep the same promises about a message. The contract, with the
 * differences that are meant, is docs/specs/MESSAGES_RUNNER_LIFECYCLE.md.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { getOAuthMcpTools } from '@/mcp/tool-definitions'
import { createService } from '../../deploy/messages-agent/src/service'
import { runChat } from '../../packages/astrid-sdk/src/chat'
import { problemReply } from '../../packages/astrid-sdk/src/chat-claude'
import { onlyReads, type ChatResult } from '../../packages/astrid-sdk/src/chat-harness'
import { ChatStore } from '../../packages/astrid-sdk/src/chat-store'
import { AstridClient } from '../../packages/astrid-sdk/src/client'
import { FakeMessagesServer } from '../support/messages-lifecycle/fake-server'
import { describeRunnerLifecycle, lifecycleBench, scripted, type RunnerKit } from '../support/messages-lifecycle/runner-cases'
import { describeServerLifecycle } from '../support/messages-lifecycle/server-cases'

const homes = mkdtempSync(join(tmpdir(), 'messages-lifecycle-'))
afterAll(() => rmSync(homes, { recursive: true, force: true }))

const ownComputer: RunnerKit = {
  // It leaves the message alone for a minute, and takes it at the check-in after that.
  retryAfterMs: 60_000 + 45_000,
  start(server, _name, agent) {
    const stop = new AbortController()
    const stopped = runChat({ model: 'opus', permissions: {} }, {
      client: new AstridClient({ origin: 'https://astrid.test', auth: { clientId: 'c', clientSecret: 's' }, fetch: server.fetch }),
      store: new ChatStore(mkdtempSync(join(homes, 'computer-'))),
      log: () => {},
      signal: stop.signal,
      harness: {
        name: 'claude',
        program: 'Claude Code',
        defaultModel: 'opus',
        allowsFolder: true,
        installed: async () => true,
        problemReply,
        start: () => {
          const killed = new AbortController()
          let changed = false
          const finished = agent(killed.signal, async () => { changed = true }).then(
            (text): ChatResult => ({ ok: true, text, sessionId: null }),
            (error: Error): ChatResult => ({ ok: false, problem: 'failed', detail: error.message, changed }),
          )
          return { finished, kill: () => killed.abort() }
        },
      },
    })
    return { stop: () => stop.abort(), stopped }
  },
}

const ANSWER_SECONDS = 240
const service: RunnerKit = {
  // The next check-in.
  retryAfterMs: 5_000,
  start(server, workerId, agent) {
    vi.stubGlobal('fetch', server.fetch)
    const running = createService(
      { appUrl: 'https://astrid.test', clientId: 'c', clientSecret: 'service-secret', workerId, atOnce: 2, answerSeconds: ANSWER_SECONDS },
      {
        answer: ({ signal, tools }) =>
          agent(signal, () => tools.find(tool => tool.name === 'create_task')!.run({ title: 'Buy milk', listId: 'l1' })),
      },
      () => {},
    )
    return { stop: () => running.stop(), stopped: running.run() }
  },
}

const inMemory = new FakeMessagesServer()
describeServerLifecycle('in memory', () => inMemory)

describeRunnerLifecycle('astrid-agent chat', ownComputer)
describeRunnerLifecycle('deploy/messages-agent', service)

/** Do not "fix" one to match the other: the contract says why each is as it is. */
describe('what astrid-agent chat does its own way (ADEV-1474)', () => {
  const bench = lifecycleBench(ownComputer)

  it('works on while Astrid cannot be reached, and its late answer still counts', async () => {
    const messageId = await bench.server.waiting()
    for (let i = 0; i < 6; i++) bench.server.faults.push({ action: 'heartbeat', refuse: 503 })
    const agent = scripted({ text: 'Late, but here.', afterMs: 110_000 })
    bench.start('first', agent)
    await bench.pass(115_000)
    expect(agent.stopped).toBe(0)
    expect(await bench.server.replies(messageId)).toEqual(['Late, but here.'])
  })

  it('says at once that an answer took too long, because ten minutes were enough', async () => {
    const messageId = await bench.server.waiting()
    const agent = scripted(scripted.untilStopped)
    bench.start('first', agent)
    await bench.pass(10 * 60_000 + 1_000)
    expect([agent.asked, agent.stopped]).toEqual([1, 1])
    expect(await bench.server.replies(messageId)).toEqual([problemReply('timeout')])
  })

  it('keeps an answer it could not deliver and sends that, so nothing its agent changed is repeated (ADEV-1485)', async () => {
    const messageId = await bench.server.waiting()
    for (let i = 0; i < 5; i++) bench.server.faults.push({ action: 'reply', refuse: 503 })
    const agent = scripted({ changesThen: 'Added it.' })
    bench.start('first', agent)
    await bench.pass(35_000 + ownComputer.retryAfterMs)
    expect(bench.server.accepted('release')).toHaveLength(1)
    expect(agent.asked).toBe(1)
    expect(await bench.server.replies(messageId)).toEqual(['Added it.'])
  })

  it("knows Astrid's tools that only read, and takes every other one for a change (ADEV-1485)", () => {
    // Only a tool that changes nothing may be added here. One that does needs a name without get_ or list_.
    const reading = getOAuthMcpTools().map(tool => tool.name).filter(name => onlyReads(name))
    expect(reading.sort()).toEqual([
      'get_agent_queue', 'get_experiment_status', 'get_list_members', 'get_list_messages', 'get_lists', 'get_my_tasks',
      'get_orchestration_policy', 'get_project_goals', 'get_project_members', 'get_task', 'get_task_comments', 'get_task_estimate', 'get_tasks', 'list_project_connectors',
    ])
  })

  it('leaves a message it gave back alone for a minute', async () => {
    await bench.server.waiting()
    const agent = scripted(new Error('overloaded'), 'Two things.')
    bench.start('first', agent)
    await bench.pass(59_000)
    expect(agent.asked).toBe(1)
  })
})

describe('what deploy/messages-agent does its own way (ADEV-1474)', () => {
  const bench = lifecycleBench(service)

  it('stops when its lease has run out unrenewed, because its token ended with it', async () => {
    await bench.server.waiting()
    for (let i = 0; i < 3; i++) bench.server.faults.push({ action: 'heartbeat', refuse: 503 })
    const agent = scripted(scripted.untilStopped, scripted.untilStopped)
    bench.start('first', agent)
    await bench.pass(59_000)
    expect(agent.stopped).toBe(0)
    await bench.pass(2_000)
    expect(agent.stopped).toBe(1)
    expect(bench.server.tried('reply')).toEqual([])
  })

  it('tries an answer that took too long once more, like any other failure', async () => {
    const messageId = await bench.server.waiting()
    const agent = scripted(scripted.untilStopped, 'Two things.')
    bench.start('first', agent)
    await bench.pass(ANSWER_SECONDS * 1_000 + 10_000)
    expect(agent.asked).toBe(2)
    expect(await bench.server.replies(messageId)).toEqual(['Two things.'])
  })
})
