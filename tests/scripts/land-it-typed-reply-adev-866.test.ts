/**
 * ADEV-866 — an owner's typed "Land it" on a merge card was ignored (ADEV-820, ADEV-821). Only the
 * tap form "1 — Land it" counted. A reply that is just option 1's label counts too; nothing else.
 */
import { describe, expect, it } from 'vitest'
import { mergeApprovalRequestComment, personApprovedMerge, type CloudHandoffComment } from '@/scripts/lib/cloud-handoff'

const head = 'b'.repeat(40)
const jon = 'jon-1'
const agent = 'ai-agent-claude'
const task = { identifier: 'ADEV-820', statusRole: 'ready', assignee: { id: agent }, lists: [{ id: 'web', ownerId: jon }] }
const card: CloudHandoffComment = {
  authorId: agent, createdAt: '2026-12-11T01:00:00Z', author: { isAIAgent: true },
  content: mergeApprovalRequestComment({ prNumber: 1263, headSha: head, why: 'Held.' }),
}
const reply = (content: string, over: Partial<CloudHandoffComment> = {}): CloudHandoffComment =>
  ({ authorId: jon, createdAt: '2026-12-11T02:00:00Z', author: { isAIAgent: false }, content, ...over })
const approved = (comments: CloudHandoffComment[], headSha = head) =>
  personApprovedMerge({ prNumber: 1263, headSha, task, comments } as Parameters<typeof personApprovedMerge>[0])

describe('typed option-1 replies (ADEV-866)', () => {
  it.each(['Land it', 'land it.', '  LAND IT!  ', '1', '1 Land it', '1 — Land it', '1. Land it'])('accepts %j', text => {
    expect(approved([card, reply(text)])).toBe(true)
  })

  it.each(['Not yet', '2', '2 — Not yet', 'land it later', 'do not land it', 'Land ur', ''])('rejects %j', text => {
    expect(approved([card, reply(text)])).toBe(false)
  })

  it('still needs a non-agent board owner, after the card, on the current head', () => {
    expect(approved([card, reply('Land it', { authorId: 'someone' })])).toBe(false)
    expect(approved([card, reply('Land it', { author: { isAIAgent: true } })])).toBe(false)
    expect(approved([card, reply('Land it', { createdAt: '2026-12-11T00:00:00Z' })])).toBe(false)
    expect(approved([card, reply('Land it')], 'c'.repeat(40))).toBe(false)
  })
})
