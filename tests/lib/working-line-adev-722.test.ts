import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import { coreWorkingLine } from '@/lib/core-rules/working-core'
import { requestCommentFocus, takeCommentFocus } from '@/lib/comment-focus'
import type { Task } from '@/types/task'

glue.initSync({ module: readFileSync(path.join(process.cwd(), 'packages', 'astrid-rules', 'web', 'astrid_rules_wasm_bg.wasm')) })

vi.useFakeTimers()
vi.setSystemTime(new Date('2026-12-09T06:00:00Z'))
const now = new Date()

const doing = (working: Partial<NonNullable<Task['working']>> | null, extra: Partial<Task> = {}) =>
  ({
    id: 't1',
    title: 'T',
    statusRole: 'doing',
    assigneeId: 'ai-agent-claude',
    working: working && {
      agentName: 'Claude Agent',
      device: 'cloud',
      since: '2026-12-09T05:46:00Z',
      live: true,
      commentId: 'c1',
      ...working,
    },
    ...extra,
  }) as Task

describe('ADEV-722: a Doing card says In progress · age from core, never the agent or device', () => {
  it('a live claim answers core age, live and the pickup comment', () => {
    expect(coreWorkingLine(glue.runJson, doing({}), now)).toEqual({ ageLabel: '14m', live: true, commentId: 'c1' })
  })

  it('a lapsed claim is not live, so it never reads In progress', () => {
    expect(coreWorkingLine(glue.runJson, doing({ live: false }), now)?.live).toBe(false)
  })

  it('a task that is not Doing, or has no working, draws nothing', () => {
    expect(coreWorkingLine(glue.runJson, doing({}, { statusRole: 'ready' }), now)).toBeNull()
    expect(coreWorkingLine(glue.runJson, doing(null), now)).toBeNull()
  })

  it('a door that throws draws nothing', () => {
    expect(coreWorkingLine(() => { throw new Error('no') }, doing({}), now)).toBeNull()
  })
})

describe('ADEV-722: the tap leaves the pickup comment for the details, once', () => {
  it('is taken once, for its own task', () => {
    requestCommentFocus('t1', 'c1')
    expect(takeCommentFocus('t2')).toBeNull()
    expect(takeCommentFocus('t1')).toBe('c1')
    expect(takeCommentFocus('t1')).toBeNull()
  })
})
