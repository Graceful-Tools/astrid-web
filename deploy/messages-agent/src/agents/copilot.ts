/**
 * Answers with the Copilot SDK.
 *
 * Each message gets a Copilot runtime of its own, in a child process that ends with the
 * answer. So nothing is shared between two people, and the runtime sees none of this
 * service's settings. By default a session has the task tools and nothing else:
 *
 *   - `mode: 'empty'` is the SDK's mode for servers with many users: no built-in tools, no
 *     settings or tools of this machine, no memory between sessions;
 *   - `availableTools` names the task tools, so no other tool is offered to the model;
 *   - any other request for permission is refused.
 *
 * `npm run check:copilot` shows this with the real SDK and a stand-in model.
 */

import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CopilotClient, RuntimeConnection, type CreateSessionOptions } from '@microsoft/copilot-sdk'
import type { CreateAgent, Question } from '../agent.ts'
import { installationTokens } from '../github-app.ts'
import { instructions, prompt } from '../instructions.ts'
import { keepSecret } from '../log.ts'

type Env = Record<string, string | undefined>

/** Who pays for the model: an organization's Copilot plan, or your own account with a model provider. */
interface Billing {
  token?: () => Promise<string>
  session: Pick<CreateSessionOptions, 'model' | 'inference' | 'github'>
}

const MAX_TOOL_TURNS = 20
const LONGEST_ANSWER_MS = 10 * 60_000

function billing(env: Env): Billing {
  const need = (name: string): string => {
    const value = env[name]
    if (!value) throw new Error(`${name} is not set`)
    return value
  }
  if (env.MODEL_BASE_URL) {
    keepSecret(env.MODEL_API_KEY)
    return {
      session: {
        model: need('MODEL'),
        github: { capi: { enabled: false }, telemetryEnabled: false },
        inference: {
          defaultProvider: 'own',
          providers: [{
            name: 'own',
            type: 'openai',
            baseUrl: env.MODEL_BASE_URL,
            wireApi: env.MODEL_WIRE_API === 'responses' ? 'responses' : 'completions',
            ...(env.MODEL_API_KEY ? { apiKey: env.MODEL_API_KEY } : {}),
          }],
        },
      },
    }
  }
  return {
    token: installationTokens({
      id: need('GITHUB_APP_ID'),
      installationId: need('GITHUB_APP_INSTALLATION_ID'),
      // In one line for an .env file: the key in base64.
      privateKey: Buffer.from(need('GITHUB_APP_PRIVATE_KEY_BASE64'), 'base64').toString('utf8'),
      apiUrl: (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, ''),
    }),
    session: { ...(env.MODEL ? { model: env.MODEL } : {}), github: { telemetryEnabled: false } },
  }
}

function sessionOptions(question: Question, session: Billing['session'], directory: string): CreateSessionOptions {
  return {
    ...session,
    workingDirectory: directory,
    systemMessage: { mode: 'replace', content: instructions(question) },
    tools: {
      definitions: question.tools.map(({ name, description, parameters, run }) => ({
        name, description, parameters, skipPermission: true, defer: 'never' as const, handler: run,
      })),
      availableTools: question.tools.map(tool => `custom:${tool.name}`),
    },
    permissions: { onRequest: () => ({ kind: 'reject', feedback: 'Only the task tools are available.' }) },
    execution: { maxToolTurns: MAX_TOOL_TURNS },
    state: { enableCrossSessionStore: false, embeddingCacheStorage: 'in-memory' },
  }
}

const createAgent: CreateAgent = env => {
  const { token, session: options } = billing(env)
  return {
    async answer(question) {
      const { signal } = question
      const directory = await mkdtemp(join(tmpdir(), 'answer-'))
      const work = join(directory, 'work')
      let client: CopilotClient | undefined
      let forget = () => {}
      await mkdir(work)
      const abort = () => void client?.forceStop().catch(() => undefined)
      try {
        const githubToken = await token?.()
        forget = keepSecret(githubToken)
        client = new CopilotClient({
          mode: 'empty',
          runtime: RuntimeConnection.forSpawnedStdio({
            baseDirectory: directory,
            workingDirectory: directory,
            // All it inherits: this service's secrets stay here.
            env: { PATH: env.PATH, HOME: directory, TMPDIR: directory, COPILOT_TELEMETRY_DISABLED: 'true' },
          }),
          github: { useLoggedInUser: false, ...(githubToken ? { token: githubToken } : {}) },
          observability: { logLevel: 'none' },
          clientInfo: { applicationName: 'messages-agent' },
        })
        signal.addEventListener('abort', abort, { once: true })
        signal.throwIfAborted()
        await client.start()
        const session = await client.createSession(sessionOptions(question, options, work))
        const reply = await session.sendAndWait({ prompt: prompt(question) }, LONGEST_ANSWER_MS)
        return reply?.data.content ?? ''
      } finally {
        signal.removeEventListener('abort', abort)
        await client?.stop().catch(() => undefined)
        await rm(directory, { recursive: true, force: true })
        forget()
      }
    },
  }
}

export default createAgent
