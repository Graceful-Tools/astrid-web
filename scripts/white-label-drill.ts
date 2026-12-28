/**
 * White label drill (ADEV-1373): does a partner's deployment keep its data through an upgrade,
 * and do two people's agents stay apart on one shared list?
 *
 *   DRILL_STATE=/tmp/drill.json npx tsx scripts/white-label-drill.ts sql | psql "$DATABASE_URL"
 *   DRILL_STATE=… SMOKE_BASE_URL=… NEXTAUTH_SECRET=… npx tsx scripts/white-label-drill.ts seed
 *   … upgrade the deployment …
 *   DRILL_STATE=… SMOKE_BASE_URL=… npx tsx scripts/white-label-drill.ts verify
 *   DRILL_STATE=… SMOKE_BASE_URL=… npx tsx scripts/white-label-drill.ts agents
 *
 * `sql` prints two people and their keys as SQL (scripts/lib/white-label-drill.ts says why).
 * `seed` then works through the public API, as a partner's tools do, on the OLD release.
 * `verify` uses the same keys on the NEW one. `agents` runs once, last: it takes one person off
 * the list. What the gaps mean for a team: docs/specs/TEAM_AGENTS.md.
 *
 * Run it on a throwaway deployment only: it leaves its people and lists behind, and the state
 * file holds their keys. .github/workflows/self-host.yml runs it.
 *
 * A line starting ⚠️ KNOWN GAP is a limit we have measured and not fixed. It does not fail the
 * run. When the gap closes the line becomes ✅ and the entry should become an ordinary check.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createUploadToken } from '../lib/storage/upload-token'
import { newDrillPeople, peopleSql, type DrillPerson } from './lib/white-label-drill'

interface AgentKey { id: string; email: string; clientId: string; clientSecret: string }
interface DrillState {
  people: DrillPerson[]
  seeded?: {
    listId: string
    listName: string
    taskId: string
    taskTitle: string
    comment: string
    upload: { path: string; content: string }
    /** What the server shows of a saved provider key: proof it could still decrypt it. */
    keyPreview: string
    agents: { ada: AgentKey; ben: AgentKey }
  }
}

const base = (process.env.SMOKE_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '')
const statePath = process.env.DRILL_STATE
if (!statePath) throw new Error('Set DRILL_STATE to a file path for the drill to keep its keys and ids in.')

const readState = () => JSON.parse(readFileSync(statePath, 'utf8')) as DrillState
const writeState = (state: DrillState) => writeFileSync(statePath, JSON.stringify(state, null, 2), { mode: 0o600 })

const failures: string[] = []
/** A limit we have measured and not fixed: reported, but not a failure. */
class KnownGap extends Error {}

async function check(name: string, run: () => Promise<string | void>): Promise<void> {
  try {
    const detail = await run()
    console.log(`✅ ${name}${detail ? ` — ${detail}` : ''}`)
  } catch (error) {
    if (error instanceof KnownGap) return console.log(`⚠️ KNOWN GAP — ${error.message}`)
    failures.push(name)
    console.log(`❌ ${name} — ${error instanceof Error ? error.message : String(error)}`)
  }
}

type Json = Record<string, any>

/** A signed-in tool: one person's or one agent's key. */
async function signIn(key: { clientId: string; clientSecret: string }) {
  const response = await fetch(`${base}/api/v1/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: key.clientId, client_secret: key.clientSecret }),
  })
  if (!response.ok) throw new Error(`sign-in answered ${response.status}`)
  const token = ((await response.json()) as { access_token: string }).access_token
  const send = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> => {
    const answer = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: { 'X-OAuth-Token': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: answer.status, body: (await answer.json().catch(() => ({}))) as Json }
  }
  return {
    send,
    /** As `send`, but anything except success is an error that says what the server said. */
    ok: async (method: string, path: string, body?: unknown): Promise<Json> => {
      const answer = await send(method, path, body)
      if (answer.status >= 300) throw new Error(`${method} ${path} answered ${answer.status}: ${JSON.stringify(answer.body).slice(0, 300)}`)
      return answer.body
    },
  }
}

const person = (state: DrillState, key: DrillPerson['key']) => state.people.find(p => p.key === key)!
const seededOf = (state: DrillState) => {
  if (!state.seeded) throw new Error('Run `seed` first.')
  return state.seeded
}
const same = (what: string, actual: unknown, expected: unknown) => {
  if (actual !== expected) throw new Error(`${what} is ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`)
}

async function seed(): Promise<void> {
  const state = readState()
  const ada = await signIn(person(state, 'ada'))
  const ben = await signIn(person(state, 'ben'))
  const run = randomUUID().slice(0, 8)

  const listName = `Drill list ${run}`
  const { list } = await ada.ok('POST', '/lists', { name: listName, privacy: 'SHARED' })
  await ada.ok('POST', `/lists/${list.id}/members`, { email: person(state, 'ben').email, role: 'admin' })

  const taskTitle = `Drill task ${run}`
  const { task } = await ada.ok('POST', '/tasks', { title: taskTitle, listIds: [list.id], priority: 2, isPrivate: false })
  const comment = `Written before the upgrade ${run}`
  await ben.ok('POST', `/tasks/${task.id}/comments`, { content: comment })

  const register = async (who: Awaited<ReturnType<typeof signIn>>, name: string): Promise<AgentKey> => {
    const { agent, oauth } = await who.ok('POST', '/custom-agents/register', { agentName: name, listIds: [list.id] })
    return { id: agent.id, email: agent.email, clientId: oauth.clientId, clientSecret: oauth.clientSecret }
  }
  const agents = { ada: await register(ada, `ada-${run}`), ben: await register(ben, `ben-${run}`) }

  // Not a real key: it only has to come back out of the encrypted column. Gemini's, because a saved
  // Claude key switches Ada's Claude to the server, which would call the provider in `agents`.
  await ada.ok('PUT', '/users/me/ai-credentials', { serviceId: 'gemini', apiKey: `drill-not-a-key-${run}` })
  const keyPreview = (await ada.ok('GET', '/users/me/ai-credentials')).keys.gemini.keyPreview as string

  const content = `uploaded before the upgrade ${run}`
  const token = createUploadToken({ pathname: `uploads/drill/${randomUUID()}.txt`, allowedContentTypes: ['text/plain'], maximumSizeInBytes: 1024 })
  const put = await fetch(`${base}/api/v1/storage/uploads/${token}`, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: content })
  if (!put.ok) throw new Error(`upload answered ${put.status}`)
  const path = new URL(((await put.json()) as { url: string }).url).pathname

  writeState({ ...state, seeded: { listId: list.id, listName, taskId: task.id, taskTitle, comment, upload: { path, content }, keyPreview, agents } })
  console.log(`✅ seeded a list, 2 people, 2 agents, a task, a comment, a saved key and a file on ${base}`)
}

async function verify(): Promise<void> {
  const state = readState()
  const seeded = seededOf(state)
  await check('a key issued before the upgrade still signs in', async () => { await signIn(person(state, 'ada')) })
  const ada = await signIn(person(state, 'ada'))
  const ben = await signIn(person(state, 'ben'))

  await check('the list and its members survived', async () => {
    const { list } = await ben.ok('GET', `/lists/${seeded.listId}`)
    same('name', list.name, seeded.listName)
  })
  await check('the task survived unchanged', async () => {
    const { task } = await ben.ok('GET', `/tasks/${seeded.taskId}`)
    same('title', task.title, seeded.taskTitle)
    same('priority', task.priority, 2)
    same('completed', task.completed, false)
  })
  await check('the comment survived', async () => {
    const { comments } = await ada.ok('GET', `/tasks/${seeded.taskId}/comments`)
    if (!(comments as Json[]).some(c => c.content === seeded.comment)) throw new Error('not among the comments')
  })
  await check('an uploaded file is still served', async () => {
    const response = await fetch(`${base}${seeded.upload.path}`)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    same('content', await response.text(), seeded.upload.content)
  })
  await check('a saved provider key still decrypts', async () => {
    same('preview', (await ada.ok('GET', '/users/me/ai-credentials')).keys.gemini?.keyPreview, seeded.keyPreview)
  })
  for (const key of ['ada', 'ben'] as const) {
    await check(`${key}'s agent signs in with its old key and reads its queue`, async () => {
      const agent = await signIn(seeded.agents[key])
      const queue = await agent.ok('GET', `/agent-queue?agent=${encodeURIComponent(seeded.agents[key].email)}`)
      same('agent id', queue.agent.id, seeded.agents[key].id)
    })
  }
  await check('new work can be written after the upgrade', async () => {
    const { task } = await ada.ok('POST', '/tasks', { title: 'Written after the upgrade', listIds: [seeded.listId], isPrivate: false })
    await ada.ok('PUT', `/tasks/${task.id}`, { completed: true })
  })
}

/** Two people, one list, an agent each: whose agent is offered which task? */
async function agents(): Promise<void> {
  const state = readState()
  const { listId, agents: keys } = seededOf(state)
  const people = { ada: await signIn(person(state, 'ada')), ben: await signIn(person(state, 'ben')) }
  const bots = { ada: await signIn(keys.ada), ben: await signIn(keys.ben) }
  const queueOf = async (who: Awaited<ReturnType<typeof signIn>>, agent: string) =>
    ((await who.ok('GET', `/agent-queue?agent=${encodeURIComponent(agent)}&listId=${listId}`)).queue as Json[]).map(t => t.id as string)
  const readyTask = async (who: Awaited<ReturnType<typeof signIn>>, title: string, assigneeId: string) =>
    (await who.ok('POST', '/tasks', { title, listIds: [listId], assigneeId, statusRole: 'ready', isPrivate: false })).task.id as string

  const workFrom = (choice: 'onlyMe' | 'everyoneOnList') =>
    people.ada.ok('PATCH', `/custom-agents/agents/${keys.ada.id}`, { workFrom: { [listId]: choice } })
  const give = (who: Awaited<ReturnType<typeof signIn>>, assigneeId: string) =>
    who.send('POST', '/tasks', { title: 'Not theirs to give', listIds: [listId], assigneeId, isPrivate: false })

  // Ben is an admin of the list, and that makes no difference. An agent seeded before ADEV-1378
  // comes through the upgrade open to everyone on its lists, so Ada closes hers first.
  await check("an agent set to \"only me\" takes no work from a list admin", async () => {
    await workFrom('onlyMe')
    const refused = await give(people.ben, keys.ada.id)
    same('status', refused.status, 403)
    same('code', refused.body.code, 'AGENT_OWNER_ONLY')
  })
  let forAda = ''
  await check("one person can hand work to the other person's own agent, once its owner allows it", async () => {
    await workFrom('everyoneOnList')
    forAda = await readyTask(people.ben, "For Ada's agent", keys.ada.id)
  })
  await check("only that person's agent is offered it", async () => {
    if (!(await queueOf(bots.ada, keys.ada.email)).includes(forAda)) throw new Error("Ada's agent was not offered it")
    if ((await queueOf(bots.ben, keys.ben.email)).includes(forAda)) throw new Error("Ben's agent was offered it")
  })
  await check("nobody can read the queue of another person's agent", async () => {
    const answer = await people.ben.send('GET', `/agent-queue?agent=${encodeURIComponent(keys.ada.email)}`)
    same('status', answer.status, 400)
  })
  await check("another person's agent cannot claim it, and its own can", async () => {
    const stolen = await bots.ben.send('POST', `/tasks/${forAda}/claim`, { action: 'claim' })
    if (stolen.status < 400) throw new Error(`Ben's agent got ${stolen.body.outcome}`)
    same('outcome', (await bots.ada.ok('POST', `/tasks/${forAda}/claim`, { action: 'claim' })).outcome, 'claimed')
  })
  // Ada's agent holds the task by now, and Ben created it, so this is a handoff between two people's agents.
  await check("one person's agent hands its task to the other person's, once its owner allows it", async () => {
    const notes = { toAgent: keys.ben.id, finished: 'Built it.', next: 'Review it.' }
    const benTakesFrom = (choice: 'onlyMe' | 'everyoneOnList') =>
      people.ben.ok('PATCH', `/custom-agents/agents/${keys.ben.id}`, { workFrom: { [listId]: choice } })
    await benTakesFrom('onlyMe')
    const refused = await bots.ada.send('POST', `/tasks/${forAda}/handoff`, notes)
    same('status', refused.status, 403)
    same('code', refused.body.code, 'AGENT_OWNER_ONLY')

    await benTakesFrom('everyoneOnList')
    same('outcome', (await bots.ada.ok('POST', `/tasks/${forAda}/handoff`, notes)).outcome, 'handed_over')
    if (!(await queueOf(bots.ben, keys.ben.email)).includes(forAda)) throw new Error("Ben's agent was not offered it")
    if ((await queueOf(bots.ada, keys.ada.email)).includes(forAda)) throw new Error("Ada's agent is still offered it")
    same('claim', (await bots.ben.ok('POST', `/tasks/${forAda}/claim`, { action: 'claim' })).outcome, 'claimed')
    const { comments } = await people.ada.ok('GET', `/tasks/${forAda}/comments`)
    if (!(comments as Json[]).some(c => c.content.includes(notes.finished) && c.content.includes(notes.next))) {
      throw new Error('no comment says what was finished and what is next')
    }
    same('a second handoff by the agent that let go', (await bots.ada.send('POST', `/tasks/${forAda}/handoff`, notes)).status, 409)
  })
  await check('both agents appear in the assignee picker for the list', async () => {
    const { users } = await people.ben.ok('GET', `/users/search?listIds=${listId}&includeAIAgents=true`)
    const ids = (users as Json[]).map(u => u.id)
    if (!ids.includes(keys.ada.id) || !ids.includes(keys.ben.id)) throw new Error('one is missing')
    return (users as Json[]).filter(u => u.isAIAgent).map(u => u.name).join(', ')
  })

  // A Claude each (ADEV-1378). Both tools ask for plain `claude`, as every existing loop does, and
  // each gets its own person's. The built-in Claude is still one account for the whole deployment.
  const claudeOf = async (who: Awaited<ReturnType<typeof signIn>>) =>
    (await who.ok('POST', '/custom-agents/register', { kind: 'claude', listIds: [listId] })).agent as { id: string; name: string }
  const claudes = { ada: { id: '', name: '' }, ben: { id: '', name: '' } }
  await check('two people register a Claude each, with no address to choose', async () => {
    claudes.ada = await claudeOf(people.ada)
    claudes.ben = await claudeOf(people.ben)
    return `${claudes.ada.name}, ${claudes.ben.name}`
  })
  await check("a task for one person's Claude is offered to that person's tool only", async () => {
    const task = await readyTask(people.ada, "For Ada's Claude", claudes.ada.id)
    if (!(await queueOf(people.ada, 'claude')).includes(task)) throw new Error("Ada's tool was not offered it")
    if ((await queueOf(people.ben, 'claude')).includes(task)) throw new Error("Ben's tool was offered it")
    const stolen = await people.ben.send('POST', `/tasks/${task}/claim`, { action: 'claim', agentMailbox: 'claude' })
    if (stolen.status < 400) throw new Error(`Ben's tool got ${stolen.body.outcome}`)
    const claimed = await people.ada.ok('POST', `/tasks/${task}/claim`, { action: 'claim', agentMailbox: 'claude' })
    same('outcome', claimed.outcome, 'claimed')
    same('assignee', claimed.task.assigneeId, claudes.ada.id)
  })
  await check('the picker says whose each Claude is, and who may give it work', async () => {
    const { users } = await people.ben.ok('GET', `/users/search?listIds=${listId}&includeAIAgents=true`)
    const agentOf = (id: string) => (users as Json[]).find(u => u.id === id)?.agent
    same("Ada's Claude, for Ben", agentOf(claudes.ada.id)?.canAssign, false)
    same("Ben's Claude, for Ben", agentOf(claudes.ben.id)?.canAssign, true)
    same('code', (await give(people.ben, claudes.ada.id)).body.code, 'AGENT_OWNER_ONLY')
    // Both people's first name is Drill, so on a list they share the picker has to say more than that.
    const ownerIn = (id: string) => agentOf(id)?.name?.owner as string | undefined
    same("whose Ada's Claude is", ownerIn(claudes.ada.id), person(state, 'ada').name)
    same("whose Ben's Claude is", ownerIn(claudes.ben.id), person(state, 'ben').name)
  })

  // Last, because it takes Ben off the list.
  await check("a person's agent goes with them when they are taken off the list", async () => {
    // Ben gives it, because on a fresh install his agent takes work from him alone (ADEV-1378).
    const left = await readyTask(people.ben, "For Ben's agent, then Ben leaves", keys.ben.id)
    if (!(await queueOf(bots.ben, keys.ben.email)).includes(left)) throw new Error("Ben's agent was not offered it to begin with")
    await people.ada.ok('DELETE', `/lists/${listId}/members/${person(state, 'ben').id}`)
    same("the length of Ben's agent's queue", (await queueOf(bots.ben, keys.ben.email)).length, 0)
    // A list you are not on reads as one that does not exist.
    same("the list's answer to Ben's agent", (await bots.ben.send('GET', `/lists/${listId}`)).status, 404)
    const { task } = await people.ada.ok('GET', `/tasks/${left}`)
    same('the assignee of the task it held', task.assigneeId ?? null, null)
    same('the column of the task it held', task.statusRole, 'ready')
  })
  await check("the other person's agent is still on the list", async () => {
    await bots.ada.ok('GET', `/lists/${listId}`)
  })
}

async function main(): Promise<void> {
  const phase = process.argv[2]
  if (phase === 'sql') {
    const people = newDrillPeople()
    writeState({ people })
    process.stdout.write(peopleSql(people))
    return
  }
  const phases: Record<string, () => Promise<void>> = { seed, verify, agents }
  if (!phase || !phases[phase]) throw new Error('Usage: white-label-drill.ts sql | seed | verify | agents')
  await phases[phase]()
  if (failures.length > 0) {
    console.log(`\n${failures.length} failed`)
    process.exitCode = 1
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
