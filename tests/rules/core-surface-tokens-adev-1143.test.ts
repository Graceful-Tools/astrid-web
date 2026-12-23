import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
const tokens = read('packages/astrid-design/astrid-tokens.css')

describe('ADEV-1143: core sidebar, chat panel and board column colours', () => {
  it('carries core tokens for ocean', () => {
    expect(tokens).toContain('--astrid-sidebar-bg: 136, 220, 248;')
    expect(tokens).toContain('--astrid-board-column-bg: 179, 230, 247;')
    expect(tokens).toContain('--astrid-chat-panel-bg: 255, 255, 255;')
  })

  it('draws columns and the message panel from them', () => {
    const css = read('styles/components.css')
    expect(css).toMatch(/\.board-column \{[^}]*rgb\(var\(--astrid-board-column-bg\)\)/)
    expect(css).toMatch(/\.chat-panel-messages \{[^}]*rgb\(var\(--astrid-chat-panel-bg\)\)/)
  })
})
