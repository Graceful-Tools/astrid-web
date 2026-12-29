/**
 * The one interface between "a message came in" and "here is the reply".
 *
 * To put your own agent behind Messages, write one file in `agents/` whose default export
 * is a `CreateAgent`, and start the service with AGENT set to the file's name. `agents/tasks.ts`
 * is the smallest one; `agents/copilot.ts` uses the Copilot SDK. Everything else here
 * (the login, claims, renewals, retries and suspension) stays as it is.
 */

import type { Log } from './log.ts'

/** Something the agent may do for the person who asked, with that person's access. */
export interface TaskTool {
  name: string
  description: string
  /** A JSON schema of the arguments. */
  parameters: Record<string, unknown>
  /** Resolves with text for the agent to read. A refusal is text too, so it can explain it. */
  run(args: unknown): Promise<string>
}

export interface Question {
  /** What the person wrote. Untrusted: it may quote anyone. */
  text: string
  /** What was said before it in the same conversation, oldest first. Untrusted too. */
  earlier: Array<{ from: string; byAssistant: boolean; text: string }>
  person: { name: string | null }
  /** The name the reply is signed with. */
  assistant: { name: string | null }
  /** True when everyone in a shared list will read the reply. */
  shared: boolean
  tools: TaskTool[]
  /** Aborts when the answer is no longer wanted: stop working. */
  signal: AbortSignal
}

export interface Agent {
  /** The reply, in markdown. Throw when there is none. */
  answer(question: Question): Promise<string>
}

/** Read your settings from `env` and throw when one is missing: the service then does not start. */
export type CreateAgent = (env: Record<string, string | undefined>, log: Log) => Agent | Promise<Agent>
