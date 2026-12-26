/**
 * ADEV-1131: say on the task when finished work cannot land.
 *
 * The ship bot knew why ADEV-1084, ADEV-1031 and ADEV-1040 sat in Doing for two days and wrote it
 * only to its log (run 51232646105). A hold that waiting cannot clear goes back to its agent with
 * the reason on the task. The comment opens with `REWORK_MARKER`, which supersedes the handoff
 * marker, so each task is told once and a later tick finds nothing current to send back.
 */

import { REWORK_MARKER } from './doing-release'

export type StuckKind = 'marker-mismatch' | 'branch-key'

/** The kind of hold that waiting cannot fix, or null (still running, short sha, no marker...). */
export function stuckHandoffKind(why: string | null | undefined): StuckKind | null {
  if (!why) return null
  if (/names another commit than head/.test(why)) return 'marker-mismatch'
  if (/the handoff is on [A-Z]+-\d+/.test(why)) return 'branch-key'
  return null
}

/** The marker sha a `marker-mismatch` reason names, or null. */
export function markedShaIn(why: string | null | undefined): string | null {
  return /marker sha ([0-9a-f]{7,40}) names/.exec(why ?? '')?.[1] ?? null
}

/** The recovery branch among `branches` (`git branch -r --contains <sha>` lines), or null. */
export function recoveryBranchFor(branches: string[]): string | null {
  for (const line of branches) {
    const name = line.trim().replace(/^origin\//, '')
    if (/^agent\/[^/]+\/recovery-/.test(name)) return name
  }
  return null
}

export function stuckHandoffComment(input: {
  why: string
  number: number
  branch: string
  headSha: string
  repo?: string
  recoveryBranch?: string | null
}): string {
  const where = input.repo ? `${input.repo}#${input.number}` : `PR #${input.number}`
  const lines = [
    `${REWORK_MARKER}: ${where} cannot land because ${input.why}.`,
    '',
    `Waiting will not clear this. The branch is \`${input.branch}\` at \`${input.headSha.slice(0, 8)}\`.`,
  ]
  if (input.recoveryBranch) {
    lines.push(`The runner saved the handed-off commit on \`${input.recoveryBranch}\`: resume from there.`)
  }
  lines.push(
    "Fix the handoff (push the commit the marker names, or rename the branch to carry this task's key), then end the report with a fresh marker naming the pushed head.",
    '',
    'Moved back to Ready, still assigned, so the next run picks it up.',
  )
  return lines.join('\n')
}

/**
 * A finished task whose AWAITING-DEPLOY commit is not in astrid-web but is on astrid-core `main`
 * (GitHub compare `main...sha` says `behind` or `identical`): production can never serve it.
 */
export function foreignDeployMarker(input: { inWeb: boolean; coreCompareStatus: string | null }): boolean {
  return !input.inWeb && (input.coreCompareStatus === 'behind' || input.coreCompareStatus === 'identical')
}
