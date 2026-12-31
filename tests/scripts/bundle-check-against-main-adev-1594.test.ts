/**
 * ADEV-1594: a full ceiling must not fail a change that did not grow the page.
 */
import { describe, expect, it } from 'vitest'
import {
  ALLOWANCE_KIB,
  baseCommitOf,
  grownPastBase,
  judge,
  type RouteSize,
} from '../../scripts/lib/route-bundle-budget'

const size = (route: string, k: number): RouteSize => ({ route, rawBytes: 0, gzipBytes: k * 1024 })
const LIST = '/[locale]/lists/[listId]'
const PARENT = 'a'.repeat(40)
const HEAD = 'c'.repeat(40)

/** Which over-ceiling routes a change is blamed for, given what `main` measures. */
const blamed = (change: RouteSize[], main: RouteSize[]) =>
  grownPastBase(judge(change, { ceilingKib: 321 }).overCeiling, main).map((row) => row.route)

describe('ADEV-1594: a change over the ceiling is judged against main', () => {
  it('passes a change that does not grow the page while main is at or over the ceiling', () => {
    expect(blamed([size(LIST, 321.1)], [size(LIST, 321.1)])).toEqual([])
    expect(blamed([size(LIST, 321.1)], [size(LIST, 321)])).toEqual([])
    expect(blamed([size(LIST, 325)], [size(LIST, 326)])).toEqual([])
  })

  it('fails a change that grows an over-ceiling route by more than the allowance', () => {
    const main = [size(LIST, 321), size('/docs', 200)]
    expect(blamed([size(LIST, 321 + ALLOWANCE_KIB)], main)).toEqual([])
    expect(blamed([size(LIST, 321.1 + ALLOWANCE_KIB)], main)).toEqual([LIST])
    expect(blamed([size('/docs', 322)], main)).toEqual(['/docs'])
  })

  it('holds a new route to the heaviest one main has', () => {
    expect(blamed([size('/new', 321.2)], [size(LIST, 321)])).toEqual([])
    expect(blamed([size('/new', 330)], [size(LIST, 321)])).toEqual(['/new'])
  })
})

describe('ADEV-1594: which commit a build is compared with', () => {
  const git = (answers: Record<string, string>) => (args: string[]) => {
    const answer = answers[args.join(' ')]
    if (answer === undefined) throw new Error(`git ${args.join(' ')} failed`)
    return answer
  }
  const merge = (branch: string) => git({
    'rev-parse --abbrev-ref HEAD': `${branch}\n`,
    'cat-file -p HEAD': `tree ${'d'.repeat(40)}\nparent ${PARENT}\nparent ${'b'.repeat(40)}\n\nmessage`,
  })
  const local = (branch: string, head: string) => git({
    'rev-parse --abbrev-ref HEAD': `${branch}\n`,
    'rev-parse HEAD': `${head}\n`,
    'merge-base origin/main HEAD': `${PARENT}\n`,
  })

  it("is the merge's first parent on a pull request and on a ship batch", () => {
    // actions/checkout leaves a pull request detached and a dispatched branch checked out.
    expect(baseCommitOf({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF_NAME: '9/merge' }, merge('HEAD'))).toBe(PARENT)
    expect(baseCommitOf({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF_NAME: 'ship-batch/abc-2' }, merge('ship-batch/abc-2'))).toBe(PARENT)
  })

  it('is nothing on main, which keeps the absolute ceiling', () => {
    expect(baseCommitOf({ GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'main' }, merge('main'))).toBeUndefined()
    expect(baseCommitOf({ GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'main' }, merge('HEAD'))).toBeUndefined()
    expect(baseCommitOf({}, local('main', HEAD))).toBeUndefined()
    // Detached at main's own commit.
    expect(baseCommitOf({}, local('HEAD', PARENT))).toBeUndefined()
  })

  it('is where a local branch left main', () => {
    expect(baseCommitOf({}, local('agent/x', HEAD))).toBe(PARENT)
    // Nothing committed yet: the build still holds the change.
    expect(baseCommitOf({}, local('agent/x', PARENT))).toBe(PARENT)
    // A cloud agent works its own branch inside a workflow run that started on main.
    expect(baseCommitOf({ GITHUB_EVENT_NAME: 'schedule', GITHUB_REF_NAME: 'main' }, local('agent/x', HEAD))).toBe(PARENT)
  })

  it('is nothing when git cannot say, so the ceiling holds', () => {
    expect(baseCommitOf({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF_NAME: 'agent/x' }, git({}))).toBeUndefined()
  })
})
