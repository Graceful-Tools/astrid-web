/**
 * Stuck task escalation (docs/specs/STUCK_TASK_ESCALATION.md): the pure rules. A task whose
 * agent keeps dying goes to the Inbox for a person instead of round Ready and Doing again.
 */
import { describe, expect, it } from 'vitest'
import {
  ESCALATION_MARKER,
  EXPIRED_LEASE_MARKER,
  STALLED_LEASE_LIMIT,
  attentionClearFor,
  attentionSetFor,
  escalationComment,
  floatAttentionFirst,
  leaseExpiriesWithoutProgress,
  leaseExpiryEscalates,
  taskAttention,
} from '@/lib/task-attention'
import { decideExpiredLease } from '@/lib/agent-task-claim'
import { attentionTargetFor, escalatedAssigneeIds } from '@/services/task-attention.service'

const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 12, minute))
const expiry = (minute: number) => ({ content: `${EXPIRED_LEASE_MARKER}, and its claim lease expired.`, createdAt: at(minute), authorId: null })
const person = (minute: number) => ({ content: 'Try the other branch.', createdAt: at(minute), authorId: 'human-1', author: { isAIAgent: false } })
const agent = (minute: number) => ({ content: 'Strategy: …', createdAt: at(minute), authorId: 'agent-1', author: { isAIAgent: true } })

describe('stuck task escalation: counting expiries', () => {
  it('counts expired-lease comments, and an agent comment between them does not reset the count', () => {
    expect(leaseExpiriesWithoutProgress([])).toBe(0)
    expect(leaseExpiriesWithoutProgress([expiry(1), agent(2), expiry(3)])).toBe(2)
  })

  it("a person's comment or an earlier escalation starts the count again", () => {
    expect(leaseExpiriesWithoutProgress([expiry(1), person(2), expiry(3)])).toBe(1)
    expect(leaseExpiriesWithoutProgress([expiry(1), expiry(2), { content: escalationComment('agent_stalled'), createdAt: at(3), authorId: null }])).toBe(0)
  })

  it('the first expiry retries and the second escalates', () => {
    expect(STALLED_LEASE_LIMIT).toBe(2)
    expect(leaseExpiryEscalates(0)).toBe(false)
    expect(leaseExpiryEscalates(1)).toBe(true)
  })
})

describe('stuck task escalation: the lease decision', () => {
  const held = {
    statusRole: 'doing', completed: false, assigneeId: 'agent-1', assigneeIds: ['agent-1', 'human-2'],
    claimHolderId: 'agent-1', enrolled: true,
  }

  it('releases to Ready on the first expiry and escalates on the second, without the holder', () => {
    expect(decideExpiredLease({ ...held, priorExpiries: 0 })).toEqual({ kind: 'release', assigneeId: 'human-2', assigneeIds: ['human-2'] })
    expect(decideExpiredLease({ ...held, priorExpiries: 1 })).toEqual({ kind: 'escalate', assigneeIds: ['human-2'] })
  })

  it('never escalates a task that moved on, is awaiting its deploy, or was not counted', () => {
    expect(decideExpiredLease({ ...held, statusRole: 'waiting', priorExpiries: 5 })).toEqual({ kind: 'clear' })
    expect(decideExpiredLease({ ...held, awaitingHandoff: true, priorExpiries: 5 })).toEqual({ kind: 'clear' })
    expect(decideExpiredLease(held).kind).toBe('release')
  })
})

describe('stuck task escalation: who it goes to', () => {
  it('is the list owner with no policy, and the named person when the policy names one', () => {
    expect(attentionTargetFor({ creatorId: 'creator', lists: [{ ownerId: 'owner' }] })).toBe('owner')
    expect(attentionTargetFor({ creatorId: 'creator', lists: [{ ownerId: 'owner', orchestrationPolicy: { escalation: { to: 'taskCreator' } } }] })).toBe('creator')
    expect(attentionTargetFor({ creatorId: 'creator', lists: [] })).toBeNull()
  })

  it('puts the target first among the assignees, once', () => {
    expect(escalatedAssigneeIds('owner', ['human-2', 'owner'])).toEqual(['owner', 'human-2'])
  })
})

describe('stuck task escalation: what a card shows', () => {
  const flagged = { completed: false, statusRole: null, attentionReason: 'agent_stalled', attentionAt: at(5) }

  it('answers only for an open Inbox card with a known reason', () => {
    expect(taskAttention(flagged)).toEqual({ reason: 'agent_stalled', at: at(5).toISOString() })
    expect(taskAttention({ ...flagged, statusRole: 'doing' })).toBeNull()
    expect(taskAttention({ ...flagged, completed: true })).toBeNull()
    expect(taskAttention({ ...flagged, attentionReason: 'something_newer' })).toBeNull()
    expect(taskAttention({ completed: false, statusRole: null })).toBeNull()
  })

  it('floats attention cards first, newest first, and leaves the rest in order', () => {
    const cards = [
      { id: 'a', statusRole: null },
      { id: 'b', ...flagged },
      { id: 'c', statusRole: null },
      { id: 'd', ...flagged, attentionAt: at(9) },
    ]
    expect(floatAttentionFirst(cards).map(card => card.id)).toEqual(['d', 'b', 'a', 'c'])
    expect(floatAttentionFirst([cards[0], cards[2]]).map(card => card.id)).toEqual(['a', 'c'])
  })

  it('is cleared by a status, a completion or a new assignee, and by nothing else', () => {
    const existing = { attentionReason: 'agent_stalled', assigneeId: 'owner' }
    const cleared = { attentionReason: null, attentionAt: null }
    expect(attentionClearFor(existing, { statusRole: 'ready' })).toEqual(cleared)
    expect(attentionClearFor(existing, { completed: true })).toEqual(cleared)
    expect(attentionClearFor(existing, { assigneeId: 'agent-1' })).toEqual(cleared)
    expect(attentionClearFor(existing, { title: 'Renamed', statusRole: null, assigneeId: 'owner' })).toEqual({})
    expect(attentionClearFor({ attentionReason: null }, { statusRole: 'ready' })).toEqual({})
  })

  it('the comment says why, and starts with the marker the count reads', () => {
    expect(escalationComment('agent_stalled', { expiries: 2 })).toMatch(/^🙋 Moved to the Inbox: .*2 times in a row/)
    expect(escalationComment('agent_wake_capped').startsWith(ESCALATION_MARKER)).toBe(true)
  })
})

describe('ADEV-505: an agent hand-back carries agent_question', () => {
  const handBack = { statusRole: null, assigneeId: 'jon' }
  const agentWrites = { actorIsAgent: true, assigneeIsPerson: true, now: at(0) }

  it('sets the reason and time when an agent hands a task to a person', () => {
    expect(attentionSetFor(handBack, agentWrites)).toEqual({ attentionReason: 'agent_question', attentionAt: at(0) })
  })

  it('does not when a person writes it, the assignee is an agent, or the write is not a hand-back', () => {
    expect(attentionSetFor(handBack, { ...agentWrites, actorIsAgent: false })).toBeNull() // no actor/existing given
    expect(attentionSetFor(handBack, { ...agentWrites, assigneeIsPerson: false })).toBeNull()
    expect(attentionSetFor({ statusRole: 'doing', assigneeId: 'jon' }, agentWrites)).toBeNull()
    expect(attentionSetFor({ assigneeId: 'jon' }, agentWrites)).toBeNull()
    expect(attentionSetFor({ statusRole: null, assigneeId: 'jon', completed: true }, agentWrites)).toBeNull()
  })

  it('ADEV-539: a person asking another person in the Inbox sets it; asking themselves or an unchanged assignee does not', () => {
    const person = { actorIsAgent: false, assigneeIsPerson: true, now: at(0), actorId: 'amy', existing: { statusRole: null, assigneeId: 'amy' } }
    expect(attentionSetFor({ assigneeId: 'jon' }, person)).toEqual({ attentionReason: 'agent_question', attentionAt: at(0) })
    expect(attentionSetFor({ statusRole: null, assigneeId: 'jon' }, { ...person, existing: { statusRole: 'ready', assigneeId: 'amy' } }))
      .toEqual({ attentionReason: 'agent_question', attentionAt: at(0) })
    expect(attentionSetFor({ assigneeId: 'amy' }, person)).toBeNull()
    expect(attentionSetFor({ assigneeId: 'jon' }, { ...person, existing: { statusRole: null, assigneeId: 'jon' } })).toBeNull()
    expect(attentionSetFor({ assigneeId: 'jon' }, { ...person, existing: { statusRole: 'ready', assigneeId: 'amy' } })).toBeNull()
    expect(attentionSetFor({ assigneeId: 'jon' }, { ...person, assigneeIsPerson: false })).toBeNull()
    expect(attentionSetFor({ assigneeId: 'jon' }, { ...person, existing: undefined })).toBeNull()
  })

  it('draws on an open Inbox card and ends when the task gets a status', () => {
    const card = { statusRole: null, completed: false, attentionReason: 'agent_question', attentionAt: at(0) }
    expect(taskAttention(card)?.reason).toBe('agent_question')
    expect(attentionClearFor(card, { statusRole: 'doing' })).toEqual({ attentionReason: null, attentionAt: null })
  })
})

describe('ADEV-647: an agent handing a person a task in Ready is waiting on them', () => {
  const agentWrites = { actorIsAgent: true, assigneeIsPerson: true, now: at(0) }
  const mergeCard = { statusRole: 'ready', assigneeId: 'jon' }

  it('sets agent_question on the merge-card handover write', () => {
    expect(attentionSetFor(mergeCard, agentWrites)).toEqual({ attentionReason: 'agent_question', attentionAt: at(0) })
    expect(attentionSetFor(mergeCard, { ...agentWrites, assigneeIsPerson: false })).toBeNull()
  })

  it('draws on an open Ready card and floats first in Ready', () => {
    const card = { statusRole: 'ready', completed: false, attentionReason: 'agent_question', attentionAt: at(0) }
    expect(taskAttention(card)?.reason).toBe('agent_question')
    expect(floatAttentionFirst([{ id: 'a', statusRole: 'ready' }, { id: 'b', ...card }]).map(c => c.id)).toEqual(['b', 'a'])
  })

  it('clears when the task moves to Doing, is completed or leaves the person', () => {
    const card = { attentionReason: 'agent_question', assigneeId: 'jon' }
    const cleared = { attentionReason: null, attentionAt: null }
    expect(attentionClearFor(card, { statusRole: 'doing' })).toEqual(cleared)
    expect(attentionClearFor(card, { completed: true })).toEqual(cleared)
    expect(attentionClearFor(card, { assigneeId: 'ai-agent-claude' })).toEqual(cleared)
  })
})
