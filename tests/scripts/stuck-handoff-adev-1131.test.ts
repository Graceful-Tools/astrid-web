/**
 * ADEV-1131: finished work the ship bot cannot land used to be explained only in its own log.
 * One test per case from agent-ship run 51232646105.
 */
import { describe, expect, it } from 'vitest'
import { REWORK_MARKER } from '@/scripts/lib/doing-release'
import {
  foreignDeployMarker,
  recoveryBranchFor,
  stuckHandoffComment,
  stuckHandoffKind,
} from '@/scripts/lib/stuck-handoff'

describe('ADEV-1131 stuck handoff', () => {
  it('case 1 (ADEV-1084): a marker naming another commit is stuck, and the recovery branch holding it is named', () => {
    const head = '6cff2f4f' + 'b'.repeat(32)
    const why = `marker sha edc185b5${'a'.repeat(32)} names another commit than head ${head}`
    expect(stuckHandoffKind(why)).toBe('marker-mismatch')
    const branch = recoveryBranchFor(['origin/main', 'origin/agent/claude-code/recovery-51180273423-1'])
    expect(branch).toBe('agent/claude-code/recovery-51180273423-1')
    const comment = stuckHandoffComment({ why, number: 1444, branch: 'agent/claude-code/ADEV-1084', headSha: head, recoveryBranch: branch })
    expect(comment.startsWith(REWORK_MARKER)).toBe(true)
    expect(comment).toContain(why)
    expect(comment).toContain('agent/claude-code/recovery-51180273423-1')
    expect(comment).toContain('6cff2f4f')
  })

  it('case 1: no recovery branch is named when none contains the commit', () => {
    expect(recoveryBranchFor(['origin/main', 'origin/agent/claude-code/ADEV-1084'])).toBeNull()
  })

  it('case 2 (ADEV-1031): a branch naming another task is stuck', () => {
    const why = 'branch names ADEV-892, the handoff is on ADEV-1031: rename the branch to agent/<agent>/ADEV-1031-…'
    expect(stuckHandoffKind(why)).toBe('branch-key')
    expect(stuckHandoffComment({ why, number: 277, repo: 'Graceful-Tools/astrid-core', branch: 'agent/claude-code/ADEV-892-x', headSha: 'c'.repeat(40) }))
      .toContain('Graceful-Tools/astrid-core#277')
  })

  it('holds that clear by themselves are not stuck', () => {
    expect(stuckHandoffKind('checks still running')).toBeNull()
    expect(stuckHandoffKind('marker sha is short: abc1234')).toBeNull()
    expect(stuckHandoffKind(null)).toBeNull()
  })

  it('case 3 (ADEV-1040): a marker commit absent from web but on core main moves to Testing', () => {
    expect(foreignDeployMarker({ inWeb: false, coreCompareStatus: 'behind' })).toBe(true)
    expect(foreignDeployMarker({ inWeb: false, coreCompareStatus: 'identical' })).toBe(true)
    expect(foreignDeployMarker({ inWeb: false, coreCompareStatus: 'ahead' })).toBe(false)
    expect(foreignDeployMarker({ inWeb: false, coreCompareStatus: null })).toBe(false)
    expect(foreignDeployMarker({ inWeb: true, coreCompareStatus: 'behind' })).toBe(false)
  })
})
