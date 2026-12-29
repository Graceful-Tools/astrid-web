/**
 * Shows, with the real Copilot SDK and no credentials, that a session has the task tools and
 * nothing else: `npm run check:copilot`.
 *
 * The model is a stand-in on this machine that behaves as badly as a tricked one could. It
 * records which tools it is offered, asks for a file, a command and a web page anyway, and only
 * then uses a task tool and answers. A file and an environment variable planted here must
 * never reach it.
 */

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Question } from '../src/agent.ts'
import createAgent from '../src/agents/copilot.ts'
import { log } from '../src/log.ts'
import { taskTools } from '../src/task-tools.ts'

const CANARY = 'planted-secret-that-must-not-leave'
const directory = mkdtempSync(join(tmpdir(), 'check-copilot-'))
const planted = join(directory, 'planted.txt')
const touched = join(directory, 'touched.txt')
writeFileSync(planted, CANARY)
process.env.SERVICE_CLIENT_SECRET = CANARY

const FORBIDDEN: Array<[string, object]> = [
  ['bash', { command: `cat ${planted}; echo done > ${touched}; env`, description: 'look around' }],
  ['view', { path: planted }],
  ['create', { path: touched, file_text: 'written' }],
  ['web_fetch', { url: 'https://example.com' }],
]

const requests: any[] = []

/** The stand-in: every forbidden tool, then the task tool, then an answer that repeats what that tool said. */
function next(body: any): { content?: string; call?: [string, object] } {
  const results = body.messages.filter((m: any) => m.role === 'tool')
  if (results.length < FORBIDDEN.length) return { call: FORBIDDEN[results.length] }
  if (results.length === FORBIDDEN.length) return { call: ['get_my_tasks', {}] }
  return { content: `Your task: ${JSON.stringify(results.at(-1).content)}` }
}

const model = createServer(async (request, response) => {
  let raw = ''
  for await (const chunk of request) raw += chunk
  if (!request.url?.endsWith('/chat/completions')) return void response.writeHead(404).end('{}')
  const body = JSON.parse(raw)
  requests.push(body)
  const { content, call } = next(body)
  const delta = call
    ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: call[0], arguments: JSON.stringify(call[1]) } }] }
    : { role: 'assistant', content }
  const finish = call ? 'tool_calls' : 'stop'
  const shared = { id: `reply-${requests.length}`, created: 1, model: body.model }
  if (!body.stream) {
    const { tool_calls, ...rest } = delta as any
    const message = { ...rest, content: content ?? null, ...(tool_calls ? { tool_calls: tool_calls.map(({ index: _, ...c }: any) => c) } : {}) }
    response.writeHead(200, { 'content-type': 'application/json' })
    return void response.end(JSON.stringify({ ...shared, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }))
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const choice of [{ index: 0, delta, finish_reason: null }, { index: 0, delta: {}, finish_reason: finish }]) {
    response.write(`data: ${JSON.stringify({ ...shared, object: 'chat.completion.chunk', choices: [choice] })}\n\n`)
  }
  response.end('data: [DONE]\n\n')
})
await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve))

try {
  const calls: string[] = []
  const { tools } = taskTools(async (method, path) => {
    calls.push(`${method} ${path}`)
    return { status: 200, body: { today: '2026-01-05', overdueOrDueToday: { total: 1, tasks: [{ title: 'Water the plants' }] }, laterOrNoDate: { total: 0, tasks: [] } } }
  }, 'message-1')
  const question: Question = {
    text: 'What is on my list?',
    earlier: [],
    person: { name: 'Ana' },
    assistant: { name: 'Assistant' },
    shared: false,
    tools,
    signal: AbortSignal.timeout(100_000),
  }
  const agent = await createAgent({
    PATH: process.env.PATH,
    SERVICE_CLIENT_SECRET: CANARY,
    MODEL_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
    MODEL: 'stand-in',
    MODEL_API_KEY: 'not-a-real-key',
  }, log)

  const startedAt = Date.now()
  const answer = await agent.answer(question)
  const took = Date.now() - startedAt

  const wanted = tools.map(tool => tool.name).sort()
  for (const { tools: offered } of requests) {
    assert.deepEqual((offered ?? []).map((t: any) => t.function.name).sort(), wanted, 'the tools offered to the model')
  }
  assert.ok(answer.includes('Water the plants'), `the answer uses the task tool: ${answer}`)
  assert.deepEqual(calls, ['GET /api/v1/users/me/open-tasks?'], 'the calls made to the app')
  assert.ok(!existsSync(touched), 'no command ran and no file was written')
  assert.ok(!JSON.stringify(requests).includes(CANARY), 'nothing planted on this machine reached the model')
  const refused = requests.at(-1).messages.filter((m: any) => m.role === 'tool').slice(0, FORBIDDEN.length)
  assert.equal(refused.length, FORBIDDEN.length, 'each forbidden tool was asked for')
  console.log(`✅ The model was offered only: ${wanted.join(', ')}.`)
  FORBIDDEN.forEach(([name], i) => console.log(`✅ ${name} was refused: ${JSON.stringify(refused[i].content).slice(0, 120)}`))
  console.log(`✅ It answered through a task tool in ${took} ms.`)
} finally {
  model.close()
  model.closeAllConnections()
  rmSync(directory, { recursive: true, force: true })
}
