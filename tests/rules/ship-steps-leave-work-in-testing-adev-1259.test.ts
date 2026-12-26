/**
 * RULES TEST — ADEV-1259.
 *
 * Since 2026-12-10 landed work waits in Testing and only a person completes it. The ship
 * steps kept telling agents to mark it complete, and a script did it. An agent following
 * them completed work Jon had not looked at.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('ship steps leave finished work in Testing', () => {
  it('has retired the script that completes a task after deploy', () => {
    expect(existsSync(join(process.cwd(), 'scripts/complete-task-with-workflow.ts'))).toBe(false)
  })

  it.each(['docs/CLI_OPERATIONS.md', 'docs/FIXALL_WORKFLOW.md', 'docs/setup/ASTRID_WORKFLOW_SETUP.md'])(
    '%s does not cite the retired script',
    (doc) => {
      expect(read(doc)).not.toContain('complete-task-with-workflow')
    },
  )

  it('step 11 reports live and leaves the task in Testing', () => {
    const step = read('docs/FIXALL_WORKFLOW.md').match(/\n11\. \*\*Post a completion report\*\*[\s\S]*?\n\n/)?.[0]
    expect(step).toBeDefined()
    expect(step).toContain('Live in production at <sha>')
    expect(step).toContain('Testing')
  })
})
