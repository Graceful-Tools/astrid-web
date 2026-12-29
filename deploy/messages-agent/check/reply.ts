/**
 * One real answer, without the app: `npm run check:reply`. It uses the agent and the keys in
 * your settings on two made-up tasks, so a wrong key or a missing permission shows here
 * and not in front of the people who write to it.
 */

import type { CreateAgent } from '../src/agent.ts'
import { log, reason } from '../src/log.ts'
import { taskTools } from '../src/task-tools.ts'

const name = process.env.AGENT || 'copilot'
const { default: createAgent } = (await import(`../src/agents/${name}.ts`)) as { default: CreateAgent }
const { tools } = taskTools(async (method, path) => {
  console.log(`   (it called ${method} ${path})`)
  if (!path.startsWith('/api/v1/users/me/open-tasks')) return { status: 404, body: { error: 'Not in this check' } }
  return {
    status: 200,
    body: {
      today: '2026-01-05',
      timeZone: 'UTC',
      overdueOrDueToday: { total: 1, tasks: [{ id: 't1', title: 'Water the plants', priority: 2, due: '2026-01-05', lists: ['Home'] }] },
      laterOrNoDate: { total: 1, tasks: [{ id: 't2', title: 'Book the train', priority: 1, due: null, lists: ['Travel'] }] },
    },
  }
}, 'check')

try {
  const agent = await createAgent(process.env, log)
  const answer = await agent.answer({
    text: 'What is on my list today?',
    earlier: [],
    person: { name: 'Ana' },
    assistant: { name: 'Assistant' },
    shared: false,
    tools,
    signal: AbortSignal.timeout(120_000),
  })
  if (!answer.trim()) throw new Error('the answer was empty')
  console.log(`✅ ${name} answered:\n\n${answer}`)
  process.exit(0)
} catch (error) {
  console.error(`❌ ${name} gave no answer: ${reason(error)}`)
  process.exit(1)
}
