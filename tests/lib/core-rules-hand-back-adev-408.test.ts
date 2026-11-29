/**
 * ADEV-408 — the Reply, Reassign & Ready target is astrid-core's `replyHandBack` rule (ADEV-399),
 * core-first: packages/astrid-rules/fixtures/hand-back.json is generated in astrid-core and vendored
 * at the pinned revision. Every case is replayed through `handBackTarget` — which flattens the task
 * into the rule's request, as the composer does — with the vendored build installed as the browser
 * door, so web cannot drift from the contract iOS asks too.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { handBackTarget } from '@/lib/reply-hand-back'
import type { Comment, Task } from '@/types/task'

const PACKAGE_DIR = path.join(process.cwd(), 'packages', 'astrid-rules')
const core = loadCoreRulesFrom(PACKAGE_DIR)

interface WireComment {
  authorId: string | null
  authorName: string | null
  authorIsAgent: boolean
  content: string
  createdAt: string
}
interface Case {
  name: string
  request: {
    assigneeId: string | null
    currentUserId: string
    completed: boolean
    comments: WireComment[]
    assignedBy?: { id: string; name: string; isAIAgent: boolean } | null
    assignedAt?: string | null
  }
  answer: { ok: true; value: unknown }
}
const fixture = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'fixtures', 'hand-back.json'), 'utf8')) as { cases: Case[] }

/** The task a client holds for a fixture case: `authorName` is the author's name, as the composer reads it. */
function taskOf(request: Case['request']): Task {
  const comments = request.comments.map((c, i) => ({
    id: `c${i}`,
    content: c.content,
    type: 'TEXT',
    authorId: c.authorId,
    author: c.authorId ? { id: c.authorId, name: c.authorName, email: '', isAIAgent: c.authorIsAgent } : null,
    taskId: 't1',
    createdAt: new Date(c.createdAt),
    updatedAt: new Date(c.createdAt),
  })) as unknown as Comment[]
  return {
    id: 't1',
    title: 'Q',
    assigneeId: request.assigneeId,
    completed: request.completed,
    comments,
    assignedBy: request.assignedBy ?? null,
    assignedAt: request.assignedAt ?? null,
  } as unknown as Task
}

describe('ADEV-408 handBackTarget asks astrid-core (hand-back.json)', () => {
  beforeEach(() => resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: kind => kind === 'replyHandBack' }))
  afterEach(() => resetBrowserCoreRulesForTests())

  it('reads the fixture, so it cannot pass by matching nothing', () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(18)
  })

  for (const c of fixture.cases) {
    it(c.name, () => {
      expect(handBackTarget(taskOf(c.request), c.request.currentUserId)).toEqual(c.answer.value)
    })
  }
})

describe('ADEV-408 handBackTarget without an answer', () => {
  const asked = fixture.cases.find(c => c.answer.value)!

  afterEach(() => resetBrowserCoreRulesForTests())

  it('offers no button before the browser door has loaded', () => {
    resetBrowserCoreRulesForTests(null)
    expect(handBackTarget(taskOf(asked.request), asked.request.currentUserId)).toBeNull()
  })

  it('offers no button when the build predates the rule', () => {
    resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: () => false })
    expect(handBackTarget(taskOf(asked.request), asked.request.currentUserId)).toBeNull()
  })

  it('offers no button when core answers with an error', () => {
    resetBrowserCoreRulesForTests({
      runJson: () => JSON.stringify({ ok: false, error: { code: 'x', kind: 'x', message: 'x' } }),
      answers: () => true,
    })
    expect(handBackTarget(taskOf(asked.request), asked.request.currentUserId)).toBeNull()
  })
})
