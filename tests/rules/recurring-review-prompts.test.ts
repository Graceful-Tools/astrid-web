/**
 * RULE — ADEV-650: the recurring reviews stay one question each, with strong instructions.
 *
 * Jon, 2026-12-06: "These will be audited by other agents, so make sure the instructions for the
 * repeating tasks are strong." The tasks on the board are only triggers. Their instructions live
 * in prompt files, mapped in docs/RECURRING_REVIEWS.md. This rule keeps the map and the files in
 * step, and holds every prompt to the sections an unattended agent, and an auditor, needs.
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

const ROOT = process.cwd()
const MAP = path.join(ROOT, 'docs', 'RECURRING_REVIEWS.md')
const RECURRING_DIR = path.join(ROOT, 'scripts', 'recurring')
const DEEP_REVIEW = 'scripts/weekly-deep-review.prompt.md'

const REQUIRED_SECTIONS = ['## The question', '## Not in scope', '## Commands', '## What to file', '## Done when']

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const recurringPrompts = () =>
  fs
    .readdirSync(RECURRING_DIR)
    .filter(name => name.endsWith('.prompt.md'))
    .map(name => `scripts/recurring/${name}`)
    .sort()

describe('recurring review prompts (ADEV-650)', () => {
  it('ADEV-650: the map lists every prompt under scripts/recurring and the deep review', () => {
    const map = fs.readFileSync(MAP, 'utf8')
    const missing = [...recurringPrompts(), DEEP_REVIEW].filter(rel => !map.includes(rel))
    expect(missing).toEqual([])
  })

  it('ADEV-650: every prompt the map links to exists', () => {
    const map = fs.readFileSync(MAP, 'utf8')
    const linked = [...map.matchAll(/\]\(\.\.\/(scripts\/[^)]+\.prompt\.md)\)/g)].map(m => m[1])
    expect(linked.length).toBeGreaterThanOrEqual(4)
    expect(linked.filter(rel => !fs.existsSync(path.join(ROOT, rel)))).toEqual([])
  })

  it.each(recurringPrompts())('ADEV-650: %s has every required section and follows the protocol', rel => {
    const text = read(rel)
    expect(REQUIRED_SECTIONS.filter(section => !text.includes(section))).toEqual([])
    expect(text).toContain('docs/RECURRING_REVIEWS.md')
    expect(text).toMatch(/\*\*Cap:\*\*/)
    expect(text).toMatch(/\*\*Prefix:\*\* `\[[a-z-]+\]`/)
    expect(text).toContain('```bash')
  })

  it('ADEV-650: no two recurring prompts file under the same prefix', () => {
    const prefixes = recurringPrompts().map(rel => read(rel).match(/\*\*Prefix:\*\* `(\[[a-z-]+\])`/)?.[1])
    expect(new Set(prefixes).size).toBe(prefixes.length)
  })

  it('ADEV-650: the deep review points at the shared protocol and hands off what others own', () => {
    const text = read(DEEP_REVIEW)
    expect(text).toContain('docs/RECURRING_REVIEWS.md')
    expect(text).toContain('## Not in scope')
    // Dependency advisories belong to the production advisories review, which uses audit:prod.
    expect(text).not.toMatch(/^npm audit/m)
  })
})
