/**
 * ADEV-1687: a settings piece says whether it serves a list, a project or both. Each way to get it
 * wrong has a fixture that must fail; the real register is held by pattern-homes-check.test.ts.
 */
import { describe, expect, it } from 'vitest'

import { checkListProjectParity, type ListProjectParityRegister, type ParityEntry } from '@/scripts/lib/list-project-parity'

const AGENTS = 'components/list-admin/Agents.tsx'
const run = (files: ParityEntry[], paths: string[], owedBudget = files.filter(f => f.for === 'owed').length) => {
  const register: ListProjectParityRegister = { description: 'x', roots: ['components/list-admin/', 'components/membership.tsx'], owedBudget, files }
  return checkListProjectParity(register, paths)
}

describe('list and project parity (ADEV-1687)', () => {
  it('fails a new settings piece that does not say whom it serves, and says what to do', () => {
    const problems = run([], [AGENTS])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(AGENTS)
    expect(problems[0]).toContain('make that one take either')
  })

  it('passes a piece for both, one with a reason, and one that is owed with its task', () => {
    const one = 'components/list-admin/Sync.tsx'
    expect(run(
      [{ path: AGENTS, for: 'both' }, { path: one, for: 'list', reason: 'Only a list is linked.' }, { path: 'components/membership.tsx', for: 'owed', task: 'ADEV-1684' }],
      [AGENTS, one, 'components/membership.tsx'],
    )).toEqual([])
  })

  it.each(['list', 'project'] as const)('fails a %s-only piece that gives no reason', only => {
    expect(run([{ path: AGENTS, for: only, reason: ' ' }], [AGENTS]).join('\n')).toContain('gives no "reason"')
  })

  it.each([undefined, 'porject'])('fails an entry that answers %s, which JSON lets through', answer => {
    const entry = { path: AGENTS, for: answer } as unknown as ParityEntry
    expect(run([entry], [AGENTS]).join('\n')).toContain('must be "both", "list", "project" or "owed"')
  })

  it('fails a piece that is owed without a task', () => {
    expect(run([{ path: AGENTS, for: 'owed', task: 'later' }], [AGENTS]).join('\n')).toContain('names no "task"')
  })

  it('never lets the owed count rise, and asks for the budget when it fell', () => {
    const owed: ParityEntry[] = [{ path: AGENTS, for: 'owed', task: 'ADEV-1684' }]
    expect(run(owed, [AGENTS], 0).join('\n')).toContain('The count never rises')
    expect(run(owed, [AGENTS], 2).join('\n')).toContain('Lower "owedBudget"')
  })

  it('fails an entry whose file is gone, and ignores files elsewhere', () => {
    expect(run([{ path: AGENTS, for: 'both' }], []).join('\n')).toContain('is gone')
    expect(run([], ['components/task-row.tsx', 'components/list-admin/helpers.ts'])).toEqual([])
  })
})
