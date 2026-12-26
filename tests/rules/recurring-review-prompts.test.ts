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
import { missingCapabilities, normalizeCapabilities, parseTaskNeeds, CLOUD_CAPABILITIES } from '@/lib/task-needs'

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

  // ADEV-1253: a cloud run took the deep review without an astrid-ios checkout, skipped most of it
  // and reported OK. The router reads `[mac]` only at the start of a title.
  it('ADEV-1253: a review whose Needs column asks for a Mac has a title no cloud run can take', () => {
    const rows = fs
      .readFileSync(MAP, 'utf8')
      .split('\n')
      .filter(line => /^\| `[^`]*\[recurring\]/.test(line))
      .map(line => line.split('|').map(cell => cell.trim()))
    expect(rows.length).toBeGreaterThanOrEqual(4)
    const cloud = normalizeCapabilities(CLOUD_CAPABILITIES)
    const cloudCanTake = (title: string) => missingCapabilities(parseTaskNeeds({ title }), cloud).length === 0
    const wrong = rows
      .map(cells => ({ title: cells[1].replace(/`/g, ''), needsMac: /\ba Mac session\b/.test(cells[5]) }))
      .filter(({ title, needsMac }) => cloudCanTake(title) === needsMac)
    expect(wrong).toEqual([])
  })

  it('ADEV-1253: the protocol has every review look for a missing trigger, and call a thin run PARTIAL', () => {
    const map = fs.readFileSync(MAP, 'utf8')
    expect(map).toContain('**Check the other triggers.**')
    expect(map).toContain('RESULT: PARTIAL')
  })
})
