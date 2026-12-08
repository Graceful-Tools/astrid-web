/**
 * ADEV-724 — cloud runs longer than an hour lost their push.
 *
 * agent-run.yml minted the GitHub App installation token once, at the start of the job. An
 * installation token lasts one hour; the session step may run 100 minutes. So a run that finished
 * after ~55 minutes could neither push its branch nor open its PR ("could not read Username for
 * 'https://github.com'", 2026-12-08), and "Preserve unfinished work" reused the same dead
 * credential, so the rescue failed too.
 *
 * The fix re-mints after the session, outside it (the app key never reaches the agent), and points
 * git and gh at the fresh token before the rescue push and the PR step. A 61-minute run cannot be
 * simulated in vitest, so this pins the shape: the order of the steps, the same app and permissions
 * as the first mint, and an override that wins over wherever actions/checkout stored its header.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const workflow = readFileSync(join(process.cwd(), '.github/workflows/agent-run.yml'), 'utf8')
const lines = workflow.split('\n')
const lineOf = (needle: string, from = 0) => lines.findIndex((line, i) => i >= from && line.includes(needle))

/** The text of the step starting at `start`, up to the next step at the same indent. */
function stepAt(start: number): string {
  const indent = lines[start].search(/\S/)
  let end = start + 1
  while (end < lines.length) {
    const line = lines[end]
    const at = line.search(/\S/)
    if (at !== -1 && at <= indent && !line.trimStart().startsWith('#')) break
    end++
  }
  return lines.slice(start, end).join('\n')
}

/** A step's `with:` block, minus comments, for comparing two mints. */
const withBlock = (step: string) =>
  step.slice(step.indexOf('with:')).split('\n').filter(l => !l.trim().startsWith('#')).map(l => l.trim()).join('\n')

describe('agent-run re-mints its GitHub token after the session (ADEV-724)', () => {
  const firstMint = lineOf('id: app-token')
  const lateMint = lineOf('id: app-token-late')
  const claudeSession = lineOf('- name: Run Claude Code')
  const codexSession = lineOf('- name: Run Codex')
  const preserve = lineOf('- name: Preserve unfinished work')
  const register = lineOf('- name: Register finished cloud handoffs')
  const repoint = lineOf('- name: Point git and gh at the fresh token')

  it('mints a second token after both harness sessions and before the rescue push', () => {
    expect(lateMint).toBeGreaterThan(-1)
    expect(lateMint).toBeGreaterThan(claudeSession)
    expect(lateMint).toBeGreaterThan(codexSession)
    expect(repoint).toBeGreaterThan(lateMint)
    expect(repoint).toBeLessThan(preserve)
    expect(preserve).toBeLessThan(register)
  })

  it('runs even when the session failed, like the rescue it serves', () => {
    expect(stepAt(lateMint - 1)).toMatch(/if: \$\{\{ always\(\) && !inputs\.dry_run && steps\.take\.outputs\.go == 'true'/)
    expect(stepAt(repoint)).toMatch(/if: \$\{\{ always\(\) && !inputs\.dry_run && steps\.take\.outputs\.go == 'true'/)
  })

  it('uses the same app, repositories and permissions as the first mint, nothing wider', () => {
    const first = stepAt(firstMint - 1)
    const late = stepAt(lateMint - 1)
    expect(first).toContain('actions/create-github-app-token@')
    expect(late).toContain('actions/create-github-app-token@')
    expect(withBlock(late)).toBe(withBlock(first))
  })

  it('overrides git with command-line-scope config, which wins over checkout\'s stored header', () => {
    const step = stepAt(repoint)
    expect(step).toContain('steps.app-token-late.outputs.token')
    expect(step).toContain('::add-mask::')
    // An empty value resets the extraheader list, then the fresh header is added: no second
    // Authorization header, wherever actions/checkout put the first one.
    expect(step).toContain('GIT_CONFIG_COUNT=2')
    expect(step).toMatch(/GIT_CONFIG_KEY_0=http\.https:\/\/github\.com\/\.extraheader/)
    expect(step).toMatch(/GIT_CONFIG_VALUE_0=["']?$/m)
    expect(step).toMatch(/GIT_CONFIG_KEY_1=http\.https:\/\/github\.com\/\.extraheader/)
    expect(step).toContain('GIT_CONFIG_VALUE_1=AUTHORIZATION: basic')
    // gh (the PR step) and the core checkout's `gh auth git-credential` read GH_TOKEN.
    expect(step).toContain('GH_TOKEN=')
    expect(step).toContain('>> "${GITHUB_ENV}"')
  })

  it('never hands the late token or the app key to a harness session', () => {
    for (const session of [claudeSession, codexSession]) {
      expect(stepAt(session)).not.toContain('app-token-late')
      expect(stepAt(session)).not.toContain('CODER_APP_PRIVATE_KEY')
    }
  })
})
