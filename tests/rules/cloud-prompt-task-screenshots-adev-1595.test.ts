/**
 * ADEV-1595: cloud workers are told how to open a task's screenshots, and may run the command.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'fs'

describe('cloud prompt: task screenshots (ADEV-1595)', () => {
  it('names the download script, before the strategy comment', () => {
    const prompt = readFileSync('.github/agent-run-prompt.md', 'utf8')
    const rule = prompt.split('\n\n').find(paragraph => paragraph.includes('ADEV-1595')) ?? ''
    expect(rule).toContain('npx tsx scripts/download-task-attachment.ts <secureFiles[].id>')
    expect(rule).toMatch(/before your strategy comment/i)
  })

  it('names a script that exists and that the runner allows', () => {
    expect(existsSync('scripts/download-task-attachment.ts')).toBe(true)
    expect(readFileSync('.github/workflows/agent-run.yml', 'utf8')).toContain('Bash(npx tsx scripts/*)')
  })
})
