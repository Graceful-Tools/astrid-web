/**
 * The end-to-end proof of ADEV-1377 and ADEV-1379 on a running stack: an approved service
 * answers two people's messages, each with only that person's tasks. First a few calls made
 * here, which also try what must be refused; then the example service partners copy
 * (deploy/messages-agent), with its adapter that needs no model.
 *
 * It follows the partner's own steps (docs/architecture/RUNTIME_BINDING_PARTNER_GUIDE.md
 * §10) over HTTP: enroll and approve the service, name it in the deployment's settings,
 * then run it. Only the accounts are written to the database, since nobody can type a
 * passkey here.
 *
 * It creates people and restarts the app, so it is never run against a stack in use:
 * scripts/self-host-smoke.ts runs it on the throwaway one in CI, and
 * scripts/messages-service-smoke.ts on a built app and a local test database.
 */

import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mintSessionToken, sessionCookieName } from '../../e2e/utils/minted-session'

/** What the proof needs from the stack besides HTTP. */
export interface StackControl {
  sql(statements: string): Promise<void>
  /** Restart the app with these settings on top of its own, and return once it answers. */
  restart(settings: Record<string, string>): Promise<void>
  /** Run the example service of deploy/messages-agent with these settings, until `stop`. */
  startExample(settings: Record<string, string>): Promise<{ stop(): Promise<void> }>
}

type Check = (name: string, run: () => Promise<string | void>) => Promise<void>
interface Person { id: string; email: string; name: string; task: string }
type Json = Record<string, any>

export async function waitUntilHealthy(base: string): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt++) {
    const ok = await fetch(`${base}/api/health`).then(response => response.ok, () => false)
    if (ok) return
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error('the app did not come back within a minute')
}

/** The compose stack of deploy/self-host, with the override CI mounts its brand by. */
export function composeStack(base: string): StackControl & {
  /** The example's own check of what the real Copilot SDK may do, in the image a partner runs. */
  checkCopilot(): void
} {
  const dir = join(process.cwd(), 'deploy', 'self-host')
  const override = join(dir, 'messages-service.override.yml')
  const compose = (args: string[], input?: string) =>
    execFileSync('docker', ['compose', '-f', join(dir, 'docker-compose.yml'), '-f', join(dir, 'brand.override.yml'), ...args], {
      input,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'inherit', 'inherit'],
    })
  // The example as a partner starts it. `wx`: never over an operator's own settings.
  const messagesEnv = join(dir, 'messages.env')
  const writeMessagesEnv = (settings: Record<string, string>) =>
    writeFileSync(messagesEnv, Object.entries(settings).map(([name, value]) => `${name}=${value}\n`).join(''), { mode: 0o600, flag: 'wx' })
  const messages = (...args: string[]) => compose(['-f', join(dir, 'docker-compose.messages.yml'), ...args])
  return {
    async sql(statements) {
      // The container's own user and database, whatever .env named them.
      compose(['exec', '-T', 'postgres', 'sh', '-c', 'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], statements)
    },
    async restart(settings) {
      const lines = Object.entries(settings).map(([name, value]) => `      ${name}: ${JSON.stringify(value)}`)
      const files = lines.length > 0 ? ['-f', override] : []
      if (lines.length > 0) writeFileSync(override, `services:\n  app:\n    environment:\n${lines.join('\n')}\n`)
      // Stopped, not left calling an app that is away: they would log the refusals as errors.
      compose(['stop', 'worker', 'cron'])
      try {
        compose([...files, 'up', '-d', '--no-deps', '--no-build', 'app'])
        await waitUntilHealthy(base)
      } finally {
        compose(['start', 'worker', 'cron'])
        rmSync(override, { force: true })
      }
    },
    async startExample(settings) {
      writeMessagesEnv(settings)
      messages('up', '-d', '--build', '--no-deps', 'messages')
      return {
        async stop() {
          messages('stop', 'messages')
          messages('logs', '--no-color', 'messages')
          messages('rm', '--force', 'messages')
          rmSync(messagesEnv)
        },
      }
    },
    checkCopilot() {
      writeMessagesEnv({})
      try {
        messages('build', 'messages')
        messages('run', '--rm', '--no-deps', 'messages', 'node', 'check/copilot.ts')
      } finally {
        rmSync(messagesEnv)
      }
    },
  }
}

export async function messagesServiceSmoke({ base, secret, stack, check }: {
  base: string
  secret: string
  stack: StackControl
  check: Check
}): Promise<void> {
  const run = randomUUID().slice(0, 8)
  const someone = (name: string): Person => ({
    id: `smoke-${name.toLowerCase()}-${run}`,
    email: `smoke-${name.toLowerCase()}-${run}@example.test`,
    name,
    task: `${name}'s own task ${run}`,
  })
  const admin = someone('Admin')
  const people = [someone('Ana'), someone('Ben')]

  const request = async (path: string, headers: Record<string, string>, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: response.status, body: (await response.json().catch(() => ({}))) as Json }
  }
  /** The same, for a step the rest depends on. */
  const must = async (path: string, headers: Record<string, string>, body?: unknown): Promise<Json> => {
    const answer = await request(path, headers, body)
    if (answer.status >= 300) throw new Error(`${path}: HTTP ${answer.status} ${JSON.stringify(answer.body.error ?? '')}`)
    return answer.body
  }
  const signedIn = async (person: Person) => ({
    cookie: `${sessionCookieName(base)}=${await mintSessionToken({ ...person, image: null }, secret)}`,
  })
  const withToken = (token: string) => ({ 'x-oauth-token': token })
  const expect = (actual: unknown, wanted: unknown, what: string) => {
    if (actual !== wanted) throw new Error(`${what}: ${JSON.stringify(actual)}, not ${JSON.stringify(wanted)}`)
  }

  await check('one approved service answers two people, each with only their own tasks (ADEV-1377, ADEV-1379)', async () => {
    const rows = [admin, ...people].map(p => `('${p.id}', '${p.email}', '${p.name}', now(), now())`)
    await stack.sql(
      `INSERT INTO "User" ("id", "email", "name", "emailVerified", "updatedAt") VALUES ${rows.join(', ')};\n` +
      `INSERT INTO "AdminUser" ("id", "userId") VALUES ('${admin.id}', '${admin.id}');\n`,
    )
    const adminSession = await signedIn(admin)

    // 1. A login for the service that can do nothing else, enrolled and approved by an admin.
    // The scope is granted only on a single-business deployment.
    await stack.restart({ ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS: 'true' })
    const { client } = await must('/api/v1/oauth/clients', adminSession, {
      name: 'Messages smoke', grantTypes: ['client_credentials'], scopes: ['messages:answer'],
    })
    const { binding } = await must('/api/v1/admin/runtime-bindings', adminSession, {
      managementScope: 'deployment-business', runtimeKind: 'business-machine', runtimeSubjectId: client.clientId,
      allowedAgentIds: ['astrid'], allowedBoardIds: [], allowedRepositoryRefs: [], transport: 'polling',
      maxConcurrentRuns: 1, billingSource: 'business-provided', credentialRef: 'cred:smoke', billingAccountRef: 'payer:smoke',
      answersMessages: true,
    })
    const lifecycle = (action: string) => must(`/api/v1/admin/runtime-bindings/${binding.id}/lifecycle`, adminSession, { action })
    for (const action of ['verify', 'approve', 'activate']) await lifecycle(action)

    // 2. The deployment names it.
    await stack.restart({ ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS: 'true', ASTRID_MESSAGES_SERVICE_BINDING: binding.id })

    // 3. Two people each have a task, and ask about it.
    const conversations: Array<{
      person: Person; session: { cookie: string }; taskId: string; channelId: string; messageId: string
    }> = []
    for (const person of people) {
      const session = await signedIn(person)
      const { list } = await must('/api/v1/lists', session, { name: `${person.name}'s list` })
      const { task } = await must('/api/v1/tasks', session, { title: person.task, listIds: [list.id], assigneeId: person.id })
      const { channel } = await must('/api/v1/chat/channels', session, { virtualKey: `virtual-chat:${person.id}:my-tasks` })
      const { message } = await must(`/api/v1/chat/channels/${channel.id}/messages`, session, { content: 'What is on my list?' })
      const status = await must(`/api/v1/chat/computer?channelId=${channel.id}`, session)
      expect(status.requests?.[0]?.state, 'offline', 'the state before the service has ever called')
      conversations.push({ person, session, taskId: task.id, channelId: channel.id, messageId: message.id })
    }

    // 4. The test service: ask what waits, claim it, read the person's tasks, answer.
    const login = await must('/api/v1/oauth/token', {}, {
      grant_type: 'client_credentials', client_id: client.clientId, client_secret: client.clientSecret,
    })
    const service = withToken(login.access_token)
    expect((await request('/api/v1/tasks', service)).status, 403, "the service's own login on /tasks")
    const { pending } = await must('/api/v1/chat/service', service, {})
    for (const { messageId } of pending as Array<{ messageId: string }>) {
      const act = (body: object) => request(`/api/v1/chat/service/requests/${messageId}`, service, { workerId: 'smoke-1', ...body })
      const { status, body: claim } = await act({ action: 'claim' })
      expect(status, 200, 'a claim')
      const asThem = withToken(claim.accessToken)
      const { tasks } = await must('/api/v1/tasks?limit=100', asThem)
      const other = conversations.find(c => c.messageId !== messageId)!
      const reach = await request(`/api/v1/tasks/${other.taskId}`, asThem)
      if (reach.status !== 403 && reach.status !== 404) throw new Error(`the other person's task: HTTP ${reach.status}`)
      const content = (tasks as Array<{ title: string }>).map(task => task.title).join('\n')
      expect((await act({ action: 'reply', claimToken: claim.claimToken, content })).status, 201, 'a reply')
      expect((await request('/api/v1/tasks', asThem)).status, 401, 'the message token after the reply')
    }

    // 5. Each person sees one answer, with their own task and nothing of the other's.
    const answersTo = async ({ session, channelId }: (typeof conversations)[number]): Promise<string[]> => {
      const { messages } = await must(`/api/v1/chat/channels/${channelId}/messages`, session)
      return (messages as Array<{ content: string; author: { isAIAgent: boolean } }>).filter(m => m.author.isAIAgent).map(m => m.content)
    }
    const expectAnswers = async (count: number) => {
      for (const conversation of conversations) {
        const { name, task } = conversation.person
        expect((await answersTo(conversation)).join(' | '), Array(count).fill(task).join(' | '), `the answers to ${name}`)
      }
    }
    const askAgain = async () => {
      for (const { session, channelId } of conversations) {
        await must(`/api/v1/chat/channels/${channelId}/messages`, session, { content: 'And now?' })
      }
    }
    await expectAnswers(1)

    // 6. The example service answers their next messages the same way.
    const example = await stack.startExample({
      AGENT: 'tasks', SERVICE_CLIENT_ID: client.clientId, SERVICE_CLIENT_SECRET: client.clientSecret,
    })
    try {
      await askAgain()
      for (let attempt = 0; attempt < 120; attempt++) {
        const answers = await Promise.all(conversations.map(answersTo))
        if (answers.every(each => each.length > 1)) break
        await new Promise(resolve => setTimeout(resolve, 500))
      }
      await expectAnswers(2)

      // 7. Suspending it stops it at once, though it is still running and still asking.
      await lifecycle('suspend')
      expect((await request('/api/v1/chat/service', service, {})).status, 403, 'the service once suspended')
      await askAgain()
      await new Promise(resolve => setTimeout(resolve, 12_000))
      await expectAnswers(2)
    } finally {
      await example.stop()
    }

    await stack.restart({})
    return conversations.map(c => c.person.name).join(' and ')
  })
}
