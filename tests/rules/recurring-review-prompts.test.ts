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

  // This repo is public; the market review is product strategy, so its task holds the instructions.
  it('ADEV-1752: the market review keeps its instructions out of this public repo', () => {
    expect(recurringPrompts().filter(rel => rel.includes('market'))).toEqual([])
    const promptCells = fs
      .readFileSync(MAP, 'utf8')
      .split('\n')
      .filter(line => line.startsWith('|') && line.includes('[recurring] Market review`'))
      .map(line => line.split('|')[3].trim())
    expect(promptCells).toEqual(["the task's own description (private, see above)"])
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

  // ADEV-1657: the unattended Mac run on 2027-01-01 was refused every command that wrote to /tmp,
  // piped into tar or worked in a sibling checkout.
  it('ADEV-1657: the deep review runs only commands an unattended session may run', () => {
    const text = read(DEEP_REVIEW)
    const commands = [...text.matchAll(/```bash\n([\s\S]*?)```/g)]
      .flatMap(block => block[1].split('\n'))
      .filter(line => !/^\s*#/.test(line))
      .join('\n')
    expect(text).not.toContain('/tmp/')
    expect(commands).not.toMatch(/\btar\b|git archive|\.\.\/astrid-/)
    // A command substitution cannot be checked against the allowlist, so it is refused.
    expect(commands).not.toMatch(/\$\(/)
    for (const [repo, branch] of [['ios', 'iosdev'], ['core', 'main'], ['windows', 'main'], ['android', 'main']]) {
      expect(commands).toContain(
        `-b ${branch} https://github.com/Graceful-Tools/astrid-${repo}.git .agent-output/dr-${repo}`,
      )
    }
    // Removed before cloning (a crashed run leaves them) and again at the end.
    expect(commands.match(/^rm -rf .*\.agent-output\/dr-ios/gm)).toHaveLength(2)
  })

  // ADEV-1739: a cloud worker was refused `cargo xtask verify-rules; echo "exit=$?"` and a `cd`
  // joined to a git command. Each printed line has to run as a call of its own.
  it('ADEV-1739: rule verification prints commands a cloud worker may run, one per line', () => {
    const text = read('scripts/recurring/rule-verification.prompt.md')
    const commands = [...text.matchAll(/```bash\n([\s\S]*?)```/g)]
      .flatMap(block => block[1].split('\n'))
      .filter(line => line.trim() && !/^\s*#/.test(line))
    expect(commands).toContain('cargo xtask verify-rules')
    expect(commands.filter(line => /;|&&|\$/.test(line))).toEqual([])
  })

  it('ADEV-1739: rule verification installs Kani before it runs the rules, and states no property count', () => {
    const text = read('scripts/recurring/rule-verification.prompt.md')
    const install = text.indexOf('\ncargo install --locked kani-verifier\n')
    const setup = text.indexOf('\ncargo kani setup\n')
    expect(install).toBeGreaterThan(-1)
    expect(setup).toBeGreaterThan(install)
    expect(text.indexOf('\ncargo xtask verify-rules\n')).toBeGreaterThan(setup)
    expect(text).toContain('count the `PROPERTY` lines')
    expect(text).not.toMatch(/\d+ as of/)
  })

  it('ADEV-1657: the deep review regenerates the Prisma client before it type-checks', () => {
    const text = read(DEEP_REVIEW)
    const generate = text.indexOf('npx prisma generate')
    expect(generate).toBeGreaterThan(-1)
    expect(generate).toBeLessThan(text.indexOf('npm run typecheck'))
  })
})
