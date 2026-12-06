/**
 * ADEV-566: no hosted Copilot gateway (ADEV-246), and the assistant workflow no longer calls Copilot
 * on the server. Copilot runs on the developer's machine (`astrid-agent run --harness copilot`).
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'

describe('ADEV-566: server-run Copilot is retired', () => {
  const workflow = fs.readFileSync('lib/assistant-workflow/run-assistant-workflow.ts', 'utf8')

  it('the assistant workflow does not call Copilot', () => {
    expect(workflow).not.toContain('callCopilot')
  })

  it('a Copilot assignment is pointed at astrid-agent', () => {
    expect(workflow).toContain('astrid-agent run --harness copilot')
  })

  it('the gateway service and its settings are gone', () => {
    expect(fs.existsSync('services/copilot-gateway')).toBe(false)
    expect(fs.readFileSync('lib/env.ts', 'utf8')).not.toContain('COPILOT_GATEWAY')
    expect(fs.readFileSync('lib/ai/providers/copilot-provider.ts', 'utf8')).not.toContain('COPILOT_GATEWAY')
  })
})
