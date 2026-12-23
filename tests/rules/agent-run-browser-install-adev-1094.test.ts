/**
 * ADEV-1094 — a package-server outage killed every cloud worker in setup.
 *
 * 2026-12-20: `npx playwright install --with-deps chromium` failed on apt's 403 from
 * packages.microsoft.com, a source the runner image ships and the app never needs.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const workflow = readFileSync(join(process.cwd(), '.github/workflows/agent-run.yml'), 'utf8')
const step = workflow.slice(workflow.indexOf('- name: Install Chromium for e2e'), workflow.indexOf('- name: Run Claude Code'))

describe('agent-run installs Chromium through a broken package server (ADEV-1094)', () => {
  it('ADEV-1094: drops the runner image\'s Microsoft apt source before apt runs', () => {
    expect(step).toContain('packages\\.microsoft\\.com')
    // ADEV-1137: without this, a missing cleanup (indexOf -1) still passes the order check below.
    expect(step).toContain('sudo rm -f')
    expect(step.indexOf('sudo rm -f')).toBeLessThan(step.indexOf('playwright install --with-deps chromium'))
  })

  it('ADEV-1094: falls back to the browser without system deps instead of failing the worker', () => {
    expect(step).toMatch(/if ! npx playwright install --with-deps chromium; then[\s\S]*npx playwright install chromium\n\s*fi/)
  })
})
