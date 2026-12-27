/**
 * The words Astrid posts, from what the model said and what the run did (ADEV-1283).
 *
 * The model's text is used as is when the run finished cleanly. Otherwise the
 * reply is written from the record, so it never claims work that was not done.
 */

import type { ToolRun } from '@/lib/astrid-agent/tool-run'
import { describeActions } from '@/lib/astrid-agent/tool-run'
import { agentSettingsLink, loadAgentMessages } from '@/lib/astrid-agent/agent-copy'
import { askBeforeDeleting, type ReplyPlace } from '@/lib/astrid-agent/held-delete'

export type FailureReason = 'key' | 'limit' | 'model' | 'unavailable' | 'empty' | 'unknown'

/** A provider's refusal. The body is only for `failureReason`: it can echo part of a key, so never log or post it. */
export class ProviderError extends Error {
  readonly reason: FailureReason
  constructor(provider: string, readonly status: number, body: string) {
    super(`${provider} API error: ${status}`)
    this.name = 'ProviderError'
    this.reason = reasonForResponse(status, body)
  }
}

function reasonForResponse(status: number, body: string): FailureReason {
  // Providers answer 400 for an empty balance and for a bad key, so read the words first.
  if (status === 402 || status === 429 || /credit balance|billing|quota/i.test(body)) return 'limit'
  if (status === 401 || status === 403 || /api key/i.test(body)) return 'key'
  if (status === 408 || status >= 500) return 'unavailable'
  return 'model'
}

export function failureReason(error: unknown): FailureReason {
  if (error instanceof ProviderError) return error.reason
  const { name, message } = (error ?? {}) as { name?: string; message?: string }
  if (name === 'TimeoutError' || name === 'AbortError' || message === 'fetch failed') return 'unavailable'
  return 'unknown'
}

export async function composeReply(args: {
  run: ToolRun
  text?: string
  failure?: FailureReason
  place: ReplyPlace
  locale: string
}): Promise<string> {
  const { run, place } = args
  const text = args.text?.trim()
  const unfinished = Boolean(args.failure) || run.outOfSteps
  if (text && !unfinished && run.heldDeletes.length === 0) return text

  const messages = await loadAgentMessages(args.locale)
  const copy = messages.astridAgent.reply
  const done = describeActions(run.actions, messages)
  const failure = args.failure ?? (!unfinished && !done && run.heldDeletes.length === 0 ? 'empty' : undefined)

  const parts: string[] = []
  if (failure) parts.push(messages.astridAgent.failure[failure].replace('{settingsLink}', () => agentSettingsLink(messages)))
  else if (run.outOfSteps) parts.push(copy.stopped)
  if (done) parts.push(done)
  else if (run.outOfSteps) parts.push(copy.nothingDone)
  if (run.heldDeletes.length > 0) parts.push(await askBeforeDeleting(run.heldDeletes, place, messages))
  else if (run.outOfSteps) parts.push(copy.askToContinue)
  return parts.join('\n\n')
}
