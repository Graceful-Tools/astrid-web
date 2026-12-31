/**
 * ADEV-1581 — who is in a project, what each may change and what leaving takes away are astrid-core's
 * `project_people` rules, core-first (ADEV-1579): packages/astrid-rules/fixtures/project-people.json is
 * generated there and vendored at the pinned revision. Every case this server asks is replayed
 * through the door it asks at.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { coreRulesDoor } from '@/lib/core-rules/agent-connections'

interface Case { name: string; request: { kind: string }; answer: unknown }

const { cases } = JSON.parse(
  readFileSync(path.join(process.cwd(), 'packages', 'astrid-rules', 'fixtures', 'project-people.json'), 'utf8'),
) as { cases: Case[] }

/** The rules lib/core-rules/project-people-core.ts asks. The rest are the apps' (web has its own). */
const ASKED = ['listRoster', 'projectPeople', 'projectPeopleChange', 'projectDeparture']

describe('ADEV-1581 the server asks astrid-core (project-people.json)', () => {
  it('has cases of every rule it asks, so it cannot pass by matching nothing', () => {
    const kinds = new Set(cases.map(c => c.request.kind))
    expect(ASKED.filter(kind => !kinds.has(kind))).toEqual([])
  })

  it.each(cases.filter(c => ASKED.includes(c.request.kind)).map(c => [c.name, c] as const))('%s', (_name, c) => {
    expect(JSON.parse(coreRulesDoor(c.request.kind)!(JSON.stringify(c.request)))).toEqual(c.answer)
  })
})
