import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postcss, { type AtRule, type Rule } from 'postcss'
import { describe, expect, it } from 'vitest'

const parse = (p: string) => postcss.parse(readFileSync(join(process.cwd(), p), 'utf8'))

/** The media queries a rule sits in, outermost first. */
function mediaOf(rule: Rule): string[] {
  const out: string[] = []
  for (let node = rule.parent; node && node.type !== 'root'; node = node.parent as typeof node) {
    if (node.type === 'atrule' && (node as AtRule).name === 'media') out.unshift((node as AtRule).params)
  }
  return out
}

describe('ADEV-1152: the message panel stands on the page on phone and tablet', () => {
  it('paints the desktop panel colour only on a wide window with a mouse', () => {
    const painted: string[][] = []
    parse('styles/components.css').walkRules('.chat-panel-messages', (rule) => {
      rule.walkDecls('background-color', () => { painted.push(mediaOf(rule)) })
    })
    // The iPad app draws the page's ground here, on its side too, where it is as wide as a desktop.
    expect(painted).toEqual([['(min-width: 1100px)', '(pointer: fine)']])
  })

  it('keeps ocean\'s white bubbles where the panel is the cyan page', () => {
    const bubbles: Record<string, string> = {}
    parse('styles/themes/ocean-theme.css').walkRules(/chat-panel-messages/, (rule) => {
      rule.walkDecls('background-color', (decl) => { bubbles[rule.selector] = decl.value })
    })
    expect(bubbles['.ocean .chat-panel-messages .chat-bubble-mine']).toContain('var(--astrid-surface), 0.85')
    expect(bubbles['.ocean .chat-panel-messages .chat-bubble-other']).toContain('var(--astrid-surface), 0.65')
  })
})
