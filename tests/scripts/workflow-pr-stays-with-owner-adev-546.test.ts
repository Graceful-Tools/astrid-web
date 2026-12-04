/**
 * ADEV-546 — an approved merge card on a `.github/workflows/` PR must leave the task with the owner.
 * The ship bot's app cannot merge workflow files (ADEV-520 holds such a PR even when approved), so
 * handing the task back to the agent only bounced it: "Dependabot PRs on web can never go green"
 * (ADEV-523, PR #1190) went to the agent at Jon's "1 — Land it" tap, and the agent, which can merge
 * nothing, wrote that the ship bot would land it. The owner merges it on GitHub instead, and web
 * completion must then still find the task, which it read only in Doing/Testing.
 */
import { describe, expect, it } from 'vitest'
import { agentEmail } from '@/lib/brand/agent-emails'
import { changesWorkflowFiles, mergeCardReturn, type CloudHandoffComment } from '@/scripts/lib/cloud-handoff'
import { awaitingDeployCompletionHandoff } from '@/scripts/lib/core-handoff'
import { workflowFileHold } from '@/scripts/lib/land-and-deploy'

const jon = 'jon-1'
const agent = 'ai-agent-claude'
const sha = 'a'.repeat(40)
const lists = [{ id: 'web', ownerId: jon }]
const heldByJon = { statusRole: 'ready', assignee: { id: jon }, lists }
const workflowFiles = [{ path: '.github/workflows/preview-deployment.yml' }, { path: 'tests/rules/x.test.ts' }]
const card: CloudHandoffComment = {
  authorId: agent, createdAt: '2026-12-04T04:05:22Z', author: { isAIAgent: true },
  content: `**Decision:** let the ship bot land #1190?\n- **1.** Land it (recommended)\n- **2.** Not yet\n\nMERGE-APPROVAL-REQUEST: #1190 ${sha}`,
}
const tap: CloudHandoffComment = { authorId: jon, createdAt: '2026-12-04T14:36:03Z', author: { isAIAgent: false }, content: '1 — Land it' }

describe('an approved workflow-file PR stays with the owner (ADEV-546)', () => {
  it('changesWorkflowFiles names only .github/workflows/ paths, and backs workflowFileHold', () => {
    expect(changesWorkflowFiles(workflowFiles)).toEqual(['.github/workflows/preview-deployment.yml'])
    expect(changesWorkflowFiles([{ path: '.github/dependabot.yml' }, { path: 'lib/a.ts' }])).toEqual([])
    expect(changesWorkflowFiles(undefined)).toEqual([])
    expect(workflowFileHold(workflowFiles)).toContain('.github/workflows/preview-deployment.yml')
  })

  it('does not hand the task back to the agent when the PR changes workflow files', () => {
    expect(mergeCardReturn({ prNumber: 1190, headSha: sha, task: heldByJon, comments: [card, tap], files: workflowFiles })).toBeNull()
  })

  it('still hands back an approved PR that changes no workflow file, as before', () => {
    expect(mergeCardReturn({ prNumber: 1190, headSha: sha, task: heldByJon, comments: [card, tap], files: [{ path: 'lib/a.ts' }] })).toBe(agent)
    expect(mergeCardReturn({ prNumber: 1190, headSha: sha, task: heldByJon, comments: [card, tap] })).toBe(agent)
  })
})

describe('awaitingDeployCompletionHandoff (ADEV-546)', () => {
  const marker: CloudHandoffComment = {
    authorId: agent, createdAt: '2026-12-04T04:05:21Z', content: `AWAITING-DEPLOY: ${sha}`,
    author: { isAIAgent: true, email: agentEmail('claude') },
  }

  it("returns the agent's marker for a task the owner holds in Ready while they merge by hand", () => {
    expect(awaitingDeployCompletionHandoff(heldByJon, [marker, card, tap])).toBe(marker)
  })

  it("not a person's marker, an agent-held Ready task, a member's, a completed task, or none", () => {
    expect(awaitingDeployCompletionHandoff(heldByJon, [{ ...marker, authorId: jon, author: { isAIAgent: false } }])).toBeNull()
    expect(awaitingDeployCompletionHandoff({ ...heldByJon, assignee: { id: agent } }, [marker])).toBeNull()
    expect(awaitingDeployCompletionHandoff({ ...heldByJon, assignee: { id: 'member-2' } }, [marker])).toBeNull()
    expect(awaitingDeployCompletionHandoff({ ...heldByJon, completed: true }, [marker])).toBeNull()
    expect(awaitingDeployCompletionHandoff(heldByJon, [])).toBeNull()
  })

  it('only when the newest handoff is that deploy marker', () => {
    const merge: CloudHandoffComment = { ...marker, createdAt: '2026-12-04T05:00:00Z', content: `AWAITING-MERGE: Graceful-Tools/astrid-core#185 ${'b'.repeat(40)}` }
    expect(awaitingDeployCompletionHandoff(heldByJon, [marker, merge])).toBeNull()
  })

  it('leaves Doing and Testing to the existing lane', () => {
    expect(awaitingDeployCompletionHandoff({ statusRole: 'doing', assignee: { id: agent }, lists }, [marker])).toBeNull()
  })
})
