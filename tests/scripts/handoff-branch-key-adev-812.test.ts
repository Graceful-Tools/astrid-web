/**
 * ADEV-812: a split task's branch named for its parent can never land, and the ship bot said only
 * "cloud handoff is absent, stale, or no longer eligible". astrid-core#237 held ADEV-797's work on
 * `agent/claude-code/ADEV-696-…`; astrid-core#220 sat on a Windows loop branch with a uuid prefix.
 * The hold now names the task that actually holds the handoff.
 */
import { describe, expect, it } from 'vitest'
import { agentEmail } from '@/lib/brand/agent-emails'
import {
  CORE_REPO,
  coreHandoffHoldReason,
  landableCorePullRequests,
  mergeHandoffHolders,
  type CorePullRequest,
} from '@/scripts/lib/core-handoff'
import { parseStartArgs } from '@/scripts/worktree-start'

const head = 'c'.repeat(40)
const parent = {
  identifier: 'ADEV-696', completed: false, statusRole: 'waiting',
  assignee: { id: 'claude-id', email: agentEmail('claude') }, lists: [{ id: 'web' }],
}
const child = { ...parent, identifier: 'ADEV-797', statusRole: 'doing' }
const childMarker = { authorId: 'claude-id', createdAt: '2026-12-11T01:00:00Z', content: `AWAITING-MERGE: ${CORE_REPO}#237 ${head}` }
const pr = (over: Partial<CorePullRequest> = {}): CorePullRequest => ({
  number: 237,
  headRefName: 'agent/claude-code/ADEV-696-client-half',
  headRefOid: head,
  baseRefName: 'main',
  isDraft: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  checks: [{ name: 'core (linux)', bucket: 'pass' }],
  files: [{ path: 'crates/astrid-core/src/lib.rs' }],
  ...over,
})
const holders = mergeHandoffHolders(CORE_REPO, [
  { task: child, comments: [childMarker] },
  { task: { identifier: 'ADEV-700' }, comments: [{ content: 'AWAITING-DEPLOY: ' + 'e'.repeat(40) }] },
])

describe('ADEV-812: the ship bot says which task holds a held PR\'s handoff', () => {
  it('ADEV-812: finds the board tasks whose newest handoff is an AWAITING-MERGE on this repo', () => {
    expect(holders).toMatchObject([{ identifier: 'ADEV-797', repo: CORE_REPO, number: 237 }])
  })

  it('ADEV-812: a branch named for the parent says the handoff is on the child', () => {
    const why = coreHandoffHoldReason({ repo: CORE_REPO, pr: pr(), listId: 'web', task: parent, comments: [], holders })
    expect(why).toMatch(/^branch names ADEV-696, the handoff is on ADEV-797/)
  })

  it('ADEV-812: a uuid-prefixed Windows loop branch says it names no identifier, and who holds it', () => {
    const uuid = pr({ headRefName: 'agent/claude/windows-5375ed43-ds38-conforms' })
    expect(coreHandoffHoldReason({ repo: CORE_REPO, pr: uuid, listId: 'web', holders }))
      .toMatch(/^branch names no task identifier \(agent\/claude\/windows-5375ed43-ds38-conforms\), the handoff is on ADEV-797/)
    expect(coreHandoffHoldReason({ repo: CORE_REPO, pr: uuid, listId: 'web', holders: [] }))
      .toMatch(/never a uuid prefix/)
  })

  it('ADEV-812: the core landing decision prints that reason, not a generic line', () => {
    const uuid = pr({ headRefName: 'agent/claude/e7aa0a0c-register-windows' })
    uuid.cloudHandoffWhy = coreHandoffHoldReason({ repo: CORE_REPO, pr: uuid, listId: 'web', holders })
    const named = pr({ cloudHandoffValid: false })
    named.cloudHandoffWhy = coreHandoffHoldReason({ repo: CORE_REPO, pr: named, listId: 'web', task: parent, holders })
    const { skipped } = landableCorePullRequests([uuid, { ...named, number: 238 }])
    expect(skipped.map(s => s.why).join('\n')).toMatch(/not an agent handoff into main .*the handoff is on ADEV-797/)
    expect(skipped.map(s => s.why).join('\n')).toMatch(/branch names ADEV-696, the handoff is on ADEV-797/)
  })

  it('ADEV-812: names the failing clause when no other task holds the handoff', () => {
    const on = (over: object, comments = [childMarker]) => coreHandoffHoldReason({
      repo: CORE_REPO, pr: pr({ headRefName: 'agent/claude-code/ADEV-797-client-half' }), listId: 'web',
      task: { ...child, ...over }, comments, holders: [] })
    expect(on({})).toBeNull()
    expect(on({ statusRole: 'waiting' })).toBe('ADEV-797 is in waiting, not Doing or Testing')
    expect(on({ assignee: { id: 'jon', email: 'jon@example.com' } })).toMatch(/assigned to jon@example.com/)
    expect(on({ lists: [{ id: 'ios' }] })).toBe('ADEV-797 is not on an accepted board')
    expect(on({}, [])).toMatch(/newest handoff is missing/)
    expect(on({}, [{ ...childMarker, content: `AWAITING-MERGE: ${CORE_REPO}#237 ${'d'.repeat(40)}` }])).toMatch(/marker sha d{40} names another commit than head c{40}/)
  })
})

describe('ADEV-812: work:start refuses an agent branch named for another task', () => {
  it('ADEV-812: a split task\'s branch named for its parent is refused, naming the right key', () => {
    expect(() => parseStartArgs(['adev-797', '--branch', 'agent/claude-code/ADEV-696-client-half']))
      .toThrow(/names ADEV-696, but the task is ADEV-797.*agent\/<harness>\/ADEV-797-/)
  })

  it('ADEV-812: a uuid-prefix agent branch for an identified task is refused', () => {
    expect(() => parseStartArgs(['ADEV-797', '--branch=agent/claude/5375ed43-ds38'])).toThrow(/names no task identifier/)
  })

  it('ADEV-812: the matching key, a free slug and a non-agent branch all still pass', () => {
    expect(parseStartArgs(['adev-797-client', '--branch', 'agent/claude-code/ADEV-797-client'])).toMatchObject({ branch: 'agent/claude-code/ADEV-797-client' })
    expect(parseStartArgs(['fix-search', '--branch', 'agent/claude-code/ADEV-1-x'])).toMatchObject({ taskIdentifier: 'fix-search' })
    expect(parseStartArgs(['adev-797', '--branch', 'task/other'])).toMatchObject({ branch: 'task/other' })
  })
})
