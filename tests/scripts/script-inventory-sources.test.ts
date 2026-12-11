/**
 * The script inventory must not depend on whose machine generated it
 * (task 67b83f7e).
 *
 * `npm run check:docs` passed locally and failed in CI, which is where it
 * gated a production deploy. The scanner read every file under the repository
 * root, and `.claude/settings.local.json` — gitignored, per-machine, and a
 * `.json` file listing pre-approved commands — read as a CALLER of the scripts
 * it names. So `check-claude-agent-user.ts` and `test-claude-api.ts` were
 * "caller" on a developer machine and "unreferenced" in a clean checkout, and
 * the committed inventory recorded a state no clean checkout can reproduce.
 *
 * Regenerating the document would not have fixed it: it would flip back the
 * next time anyone regenerated it locally.
 */
import { describe, it, expect } from 'vitest'
import { relative, sep } from 'node:path'
import { runGit } from '@/scripts/lib/git-exec'
import {
  scannableSources,
  trackedPaths,
  activeScripts,
  buildInventory,
  inventoryProblems,
} from '@/scripts/lib/script-inventory'

const root = process.cwd()

/**
 * Batched, because asking git once per file took ~55s and a per-file
 * `check-ignore --quiet` also reported paths as ignored that a batched query
 * and `git ls-files | git check-ignore --stdin` both agree are not.
 */
function gitIgnoredAmong(relativePaths: string[]): string[] {
  if (relativePaths.length === 0) return []
  // runGit retries a spawn the machine refused rather than reporting it as an
  // answer, which is how this file went red naming files that were fine
  // (task cea0ddf5).
  const result = runGit(root, ['check-ignore', '--stdin'], {
    input: relativePaths.join('\n'),
  })
  // check-ignore exits 1 for "nothing matched"; anything else non-zero, and
  // the "no git here" case, leave nothing to report as ignored.
  if (!result.ok) return []
  return result.stdout.split('\n').filter(Boolean)
}

/*
 * These walk scripts/ and shell out to git, which measures at ~3.4s on an idle
 * machine — against vitest's 5s default. That is not a margin, it is a coin
 * toss: this file timed out in a full-suite run while passing in isolation, and
 * a gate that fails on load is a gate people learn to re-run rather than read.
 *
 * The budget is raised for THIS file only. The 5s default is worth keeping
 * everywhere else, where it catches a genuine hang.
 */
describe('script inventory sources (task 67b83f7e)', { timeout: 30_000 }, () => {
  it('scans no gitignored file, so the answer is the same in a clean checkout', () => {
    const scanned = scannableSources(root).map(path => relative(root, path))

    expect(gitIgnoredAmong(scanned)).toEqual([])
  })

  it('specifically does not read .claude/settings.local.json', () => {
    // The exact file that broke this: gitignored, per-machine, and a .json
    // listing pre-approved commands, so it read as a caller of every script it
    // names. Named explicitly so the regression is legible rather than implied.
    const scanned = scannableSources(root).map(path => relative(root, path))

    expect(scanned).not.toContain('.claude/settings.local.json')
  })

  it('scans no untracked file either', () => {
    const tracked = trackedPaths(root)
    expect(tracked, 'git must be answering for this test to mean anything').not.toBeNull()

    const untracked = scannableSources(root)
      // git's paths use `/` on every platform (ADEV-816, task ff990d64).
      .map(path => relative(root, path).split(sep).join('/'))
      .filter(path => !tracked!.has(path))

    expect(untracked).toEqual([])
  })

  it('classifies only committed scripts, so a scratch file cannot enter the inventory', () => {
    const tracked = trackedPaths(root)!
    const uncommitted = activeScripts(root).filter(name => !tracked.has(`scripts/${name}`))

    expect(uncommitted).toEqual([])
  })

  it('agrees with the committed docs/SCRIPT_INVENTORY.md', () => {
    // The check `npm run check:docs` runs, asserted here so a mismatch surfaces
    // in the unit suite rather than ten minutes into a deploy.
    expect(inventoryProblems(root, buildInventory(root))).toEqual([])
  })
})
