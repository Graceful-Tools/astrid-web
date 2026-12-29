/** Starts the service from its environment. The settings are in README.md. */

import { hostname } from 'node:os'
import type { CreateAgent } from './agent.ts'
import { recordCheckIn } from './heartbeat.ts'
import { log, reason } from './log.ts'
import { createService, type ServiceSettings } from './service.ts'

function readSettings(env: Record<string, string | undefined>): ServiceSettings {
  const need = (name: string): string => {
    const value = env[name]
    if (!value) throw new Error(`${name} is not set`)
    return value
  }
  const whole = (name: string, fallback: number, max: number): number => {
    const value = Number(env[name] || fallback)
    if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`${name} must be a whole number from 1 to ${max}`)
    return value
  }
  return {
    appUrl: need('APP_URL'),
    clientId: need('SERVICE_CLIENT_ID'),
    clientSecret: need('SERVICE_CLIENT_SECRET'),
    workerId: (env.WORKER_ID || hostname()).replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, 128),
    atOnce: whole('ANSWERS_AT_ONCE', 4, 100),
    answerSeconds: whole('ANSWER_SECONDS', 240, 540),
  }
}

/** The agent is a file in agents/, named by AGENT. */
async function loadAgent(name: string) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error('AGENT must be the name of a file in src/agents, without .ts')
  const { default: createAgent } = (await import(`./agents/${name}.ts`)) as { default: CreateAgent }
  return createAgent(process.env, log)
}

async function main() {
  const settings = readSettings(process.env)
  const name = process.env.AGENT || 'copilot'
  const service = createService(settings, await loadAgent(name), log, recordCheckIn)

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      log('info', 'stopping')
      void service.stop()
    })
  }
  log('info', 'started', { agent: name, worker: settings.workerId })
  await service.run()
}

main().then(
  () => process.exit(0),
  error => {
    log('error', 'cannot-start', { reason: reason(error) })
    process.exit(1)
  },
)
