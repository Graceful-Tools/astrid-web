import { describe, expect, it } from 'vitest'
import { holdsForWorkflowPush, needsWorkflowPush, touchesWorkflowFiles } from '../../scripts/lib/claim-next'

const agent = { isAIAgent: true }
const person = { isAIAgent: false }
const marker = { content: 'NEEDS-WORKFLOW-PUSH: agent/claude-code/ADEV-510', author: agent, createdAt: '2026-12-07T01:00:00Z' }

describe('ADEV-655: do not re-claim a task whose change needs a .github/workflows push', () => {
  it('holds a task whose newest agent marker has no person comment after it', () => {
    expect(holdsForWorkflowPush([marker])).toBe(true)
    expect(holdsForWorkflowPush([marker, { content: 'AGENT note', author: agent, createdAt: '2026-12-07T02:00:00Z' }])).toBe(true)
  })

  it('lets the task go once a person comments after the marker', () => {
    expect(holdsForWorkflowPush([marker, { content: 'pushed it', author: person, createdAt: '2026-12-07T02:00:00Z' }])).toBe(false)
    expect(holdsForWorkflowPush([{ content: 'earlier', author: person, createdAt: '2026-12-07T00:00:00Z' }, marker])).toBe(true)
  })

  it('ignores a system event, a person quoting the marker, and tasks with no marker', () => {
    expect(holdsForWorkflowPush([marker, { content: 'moved', author: person, systemEventType: 'x', createdAt: '2026-12-07T02:00:00Z' }])).toBe(true)
    expect(holdsForWorkflowPush([{ content: 'NEEDS-WORKFLOW-PUSH: x', author: person, createdAt: '2026-12-07T01:00:00Z' }])).toBe(false)
    expect(holdsForWorkflowPush([])).toBe(false)
  })

  it('fails open when the comment read errors', async () => {
    expect(await needsWorkflowPush({ id: 'a' }, async () => { throw new Error('down') })).toBe(false)
    expect(await needsWorkflowPush({ id: 'a' }, async () => [marker])).toBe(true)
  })

  it('recognises a diff under .github/workflows/', () => {
    expect(touchesWorkflowFiles(['lib/a.ts', '.github/workflows/agent-run.yml'])).toBe(true)
    expect(touchesWorkflowFiles(['./.github/workflows/x.yml'])).toBe(true)
    expect(touchesWorkflowFiles(['.github/agent-run-prompt.md', 'docs/a.md'])).toBe(false)
  })
})
