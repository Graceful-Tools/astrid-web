/**
 * ADEV-393 — "Ready and reassign doesn't show up when I comment on a task assigned to me by an
 * agent. It should, even when there are no comments from the agent." The hand-back target is
 * whichever is newer: the newest comment by someone else, or the assignment someone else made.
 * The same rule as astrid-ios `ReplyHandBack.swift`.
 */
import path from 'node:path'
import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { handBackTarget } from '@/lib/reply-hand-back'
import type { Comment, Task, TaskAssignedBy, User } from '@/types/task'

// The rule is astrid-core's (ADEV-408): the browser door answers it, installed here from the vendored build.
const core = loadCoreRulesFrom(path.join(process.cwd(), 'packages', 'astrid-rules'))
beforeEach(() => resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: () => true }))
afterEach(() => resetBrowserCoreRulesForTests())

const me: User ={ id: 'me', name: 'Jon', email: 'jon@example.com', createdAt: new Date() }
const person: User = { id: 'pat', name: 'Pat', email: 'pat@example.com', createdAt: new Date() }
const claude: TaskAssignedBy = { id: 'ai-agent-claude', name: 'Claude', image: null, isAIAgent: true }

let seq = 0
function comment(author: User | null, at: string, content = 'x'): Comment {
  seq += 1
  return {
    id: `c${seq}`,
    content,
    type: 'TEXT',
    author,
    authorId: author?.id ?? null,
    taskId: 't1',
    createdAt: new Date(at),
    updatedAt: new Date(at),
  }
}

function task(extra: Partial<Task> = {}): Task {
  return { id: 't1', title: 'Q', assigneeId: 'me', assignee: me, completed: false, comments: [], ...extra } as Task
}

describe('ADEV-393 hand-back target with the assignment', () => {
  it('ADEV-393: an agent assigned the task with no comments — the button targets the agent in Ready', () => {
    const t = task({ assignedBy: claude, assignedAt: '2026-11-05T10:00:00.000Z' })
    expect(handBackTarget(t, 'me')).toEqual({
      userId: 'ai-agent-claude', name: 'Claude', isAgent: true, statusRole: 'ready',
    })
  })

  it('ADEV-393: only my own comments and system lines — the assignment still decides', () => {
    const t = task({
      assignedBy: claude,
      assignedAt: '2026-11-01T10:00:00.000Z',
      comments: [comment(me, '2026-11-02T10:00:00Z'), comment(null, '2026-11-03T10:00:00Z')],
    })
    expect(handBackTarget(t, 'me')?.userId).toBe('ai-agent-claude')
  })

  it('ADEV-393: a newer assignment beats an older comment', () => {
    const t = task({
      assignedBy: claude,
      assignedAt: '2026-11-05T10:00:00.000Z',
      comments: [comment(person, '2026-11-04T10:00:00Z')],
    })
    expect(handBackTarget(t, 'me')?.userId).toBe('ai-agent-claude')
  })

  it('ADEV-393: a newer comment beats an older assignment', () => {
    const t = task({
      assignedBy: claude,
      assignedAt: '2026-11-03T10:00:00.000Z',
      comments: [comment(person, '2026-11-04T10:00:00Z')],
    })
    expect(handBackTarget(t, 'me')).toEqual({ userId: 'pat', name: 'Pat', isAgent: false, statusRole: null })
  })

  it('ADEV-393: a tie goes to the assignment', () => {
    const t = task({
      assignedBy: claude,
      assignedAt: '2026-11-04T10:00:00.000Z',
      comments: [comment(person, '2026-11-04T10:00:00Z')],
    })
    expect(handBackTarget(t, 'me')?.userId).toBe('ai-agent-claude')
  })

  it('ADEV-393: assignedBy equal to me is ignored', () => {
    const self: TaskAssignedBy = { id: 'me', name: 'Jon', image: null, isAIAgent: false }
    expect(handBackTarget(task({ assignedBy: self, assignedAt: '2026-11-05T10:00:00.000Z' }), 'me')).toBeNull()
    const t = task({
      assignedBy: self,
      assignedAt: '2026-11-05T10:00:00.000Z',
      comments: [comment(person, '2026-11-04T10:00:00Z')],
    })
    expect(handBackTarget(t, 'me')?.userId).toBe('pat')
  })

  it('ADEV-393: a person who assigned it goes back without Ready', () => {
    const pat: TaskAssignedBy = { id: 'pat', name: 'Pat', image: null, isAIAgent: false }
    expect(handBackTarget(task({ assignedBy: pat, assignedAt: '2026-11-05T10:00:00.000Z' }), 'me')).toEqual({
      userId: 'pat', name: 'Pat', isAgent: false, statusRole: null,
    })
  })

  it('ADEV-393: still nothing on a task not assigned to me, or completed', () => {
    expect(handBackTarget(task({ assigneeId: 'pat', assignedBy: claude }), 'me')).toBeNull()
    expect(handBackTarget(task({ completed: true, assignedBy: claude }), 'me')).toBeNull()
  })
})

describe('ADEV-393 AGENT-HANDBACK comments', () => {
  it('ADEV-393: an AGENT-HANDBACK comment signed by me targets the agent, in Ready', () => {
    const t = task({
      comments: [
        comment(person, '2026-11-01T10:00:00Z'),
        comment(me, '2026-11-02T10:00:00Z', '**Decision:** which one?\nAGENT-HANDBACK: claude'),
      ],
    })
    expect(handBackTarget(t, 'me')).toEqual({
      userId: 'ai-agent-claude', name: 'Claude Agent', isAgent: true, statusRole: 'ready',
    })
  })

  it('ADEV-393: the name comes from the author when the author is that agent', () => {
    const agent: User = { id: 'ai-agent-codex', name: 'Codex', email: 'codex@example.com', createdAt: new Date(), isAIAgent: true }
    const t = task({ comments: [comment(agent, '2026-11-02T10:00:00Z', 'Q?\nAGENT-HANDBACK: codex')] })
    expect(handBackTarget(t, 'me')).toEqual({
      userId: 'ai-agent-codex', name: 'Codex', isAgent: true, statusRole: 'ready',
    })
  })

  it('ADEV-393: my plain reply after the question does not hide it', () => {
    const t = task({
      comments: [
        comment(me, '2026-11-02T10:00:00Z', 'Q?\nAGENT-HANDBACK: claude'),
        comment(me, '2026-11-03T10:00:00Z', 'the answer'),
      ],
    })
    expect(handBackTarget(t, 'me')?.userId).toBe('ai-agent-claude')
  })

})
