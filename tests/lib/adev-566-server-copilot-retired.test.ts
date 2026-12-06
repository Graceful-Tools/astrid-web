/**
 * ADEV-566: server-run Copilot is retired from the assistant workflow, and the
 * unhosted Copilot gateway (services/copilot-gateway, COPILOT_GATEWAY_*) is gone.
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import { COPILOT_SERVER_RUN_RETIRED } from '@/lib/assistant-workflow/run-assistant-workflow'

describe('ADEV-566 server-run Copilot', () => {
  it('the assistant workflow no longer calls Copilot from the server', () => {
    const workflow = fs.readFileSync('lib/assistant-workflow/run-assistant-workflow.ts', 'utf8')
    expect(workflow).not.toContain('callCopilot')
    expect(workflow).toContain('COPILOT_SERVER_RUN_RETIRED')
  })

  it('tells the user how to run Copilot on their own machine', () => {
    expect(COPILOT_SERVER_RUN_RETIRED).toContain('astrid-agent run --harness copilot')
  })

  it('the gateway service and its settings are removed', () => {
    expect(fs.existsSync('services/copilot-gateway')).toBe(false)
    expect(fs.readFileSync('lib/env.ts', 'utf8')).not.toContain('COPILOT_GATEWAY')
    expect(fs.readFileSync('lib/ai/providers/copilot-provider.ts', 'utf8')).not.toContain('COPILOT_GATEWAY')
  })
})
