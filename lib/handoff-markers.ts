/**
 * The line finished work ends its report with, and which one a task's thread currently stands on:
 *
 *   AWAITING-DEPLOY: <sha>                  a web task, done once production serves the commit
 *   AWAITING-MERGE: <repo>#<n> <head sha>   a core or sibling-repo task, done once its PR merges
 *
 * One copy for the ship bot (through scripts/lib/core-handoff.ts) and the claim route (ADEV-1555).
 */
import { parseBlockedConditions } from '@/lib/ready-queue-scope'

export interface AwaitingMerge {
  repo: string
  number: number
  sha: string
}

export type Handoff = ({ kind: 'merge' } & AwaitingMerge) | { kind: 'deploy'; sha: string }

// A line of its own, like AWAITING-DEPLOY: prose that mentions the marker is not one.
const AWAITING_MERGE_LINE = /^\s*awaiting-merge:\s*([\w.-]+\/[\w.-]+)#(\d+)\s+([0-9a-f]{7,40})\b/i

/** The marker a comment carries, or null. The last such line in the comment wins. */
export function parseAwaitingMerge(content: string | null | undefined): AwaitingMerge | null {
  let found: AwaitingMerge | null = null
  for (const line of (content ?? '').split('\n')) {
    const match = AWAITING_MERGE_LINE.exec(line)
    if (match) found = { repo: match[1], number: Number(match[2]), sha: match[3].toLowerCase() }
  }
  return found
}

/** The line a run ends its report with. One place, so the docs and the parser agree. */
export function awaitingMergeMarker(handoff: AwaitingMerge): string {
  return `AWAITING-MERGE: ${handoff.repo}#${handoff.number} ${handoff.sha}`
}

/** The marker line for either kind of handoff. */
export function handoffMarker(handoff: Handoff): string {
  return handoff.kind === 'merge' ? awaitingMergeMarker(handoff) : `AWAITING-DEPLOY: ${handoff.sha}`
}

const time = (value: string | Date | null | undefined) => {
  const at = value ? new Date(value).getTime() : NaN
  return Number.isNaN(at) ? 0 : at
}

/** The handoff one comment carries, of either kind, or null. */
export function handoffIn(comment: { content?: string | null }): Handoff | null {
  const merge = parseAwaitingMerge(comment.content)
  if (merge) return { kind: 'merge', ...merge }
  const deploy = parseBlockedConditions([{ content: comment.content ?? '' }]).awaitingDeploy
  return deploy ? { kind: 'deploy', sha: deploy } : null
}

/**
 * The task's current handoff: the newest comment carrying either marker. A web
 * `AWAITING-DEPLOY` after a core `AWAITING-MERGE` replaces it, and the other way round,
 * so a task never waits on two things at once.
 */
export function latestHandoff(
  comments: Array<{ content?: string | null; createdAt?: string | Date | null }>,
): Handoff | null {
  const newestFirst = [...comments].sort((a, b) => time(b.createdAt) - time(a.createdAt))
  for (const comment of newestFirst) {
    const handoff = handoffIn(comment)
    if (handoff) return handoff
  }
  return null
}
