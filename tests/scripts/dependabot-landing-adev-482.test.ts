/**
 * ADEV-482 — Dependabot PRs in astrid-ios, astrid-windows and astrid-core land from the web ship
 * bot (or go to an Astrid card), so Jon never merges one on GitHub. On 2026-11-29 he was handed
 * windows#36 and #29 because those repos have no auto-merge.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { CORE_REPO, mergedCompletionComment } from '@/scripts/lib/core-handoff'
import {
  bumpKind,
  parseBumps,
  dependabotVerdict,
  dependabotVerdictFor,
  dependabotGhToken,
  mergeTokenDiffersFromRead,
  approvedWaitHandover,
  autoMergeWorkflowLands,
  dependabotTaskOnClose,
  shipPassNeeded,
  nextChainDepth,
  dependabotTaskTitle,
  findDependabotTask,
  dependabotTaskRef,
  type DependabotPullRequest,
} from '@/scripts/lib/dependabot-landing'

const SHA = 'a'.repeat(40)
const green = [{ name: 'shell (build + tests)', bucket: 'pass' }, { name: 'socket', bucket: 'skipping' }]
const pr = (over: Partial<DependabotPullRequest> = {}): DependabotPullRequest => ({
  number: 36,
  title: 'Bump Microsoft.Windows.SDK.BuildTools and Microsoft.WindowsAppSDK',
  body: 'Updated [Microsoft.Windows.SDK.BuildTools](https://aka.ms/x) from 10.0.26100.4654 to 10.0.28000.2957.\n\n' +
    'Updated [Microsoft.WindowsAppSDK](https://github.com/microsoft/windowsappsdk) from 2.6.5 to 2.7.0.\n\n' +
    '<details>\n<summary>Release notes</summary>\nUpdated ONNX Runtime from 1.0 to 2.0 in the notes.\n</details>',
  headRefName: 'dependabot/nuget/app/Astrid.App/minor-and-patch-fbda82a536',
  headRefOid: SHA,
  baseRefName: 'main',
  isDraft: false,
  isCrossRepository: false,
  mergeStateStatus: 'CLEAN',
  author: { login: 'app/dependabot' },
  files: [{ path: 'app/Astrid.App/Astrid.App.csproj' }, { path: 'app/Astrid.App/packages.lock.json' }],
  checks: green,
  ...over,
})

describe('bumpKind (ADEV-482)', () => {
  it('reads the first component that differs, and 0.x minors as major', () => {
    expect(bumpKind('2.6.5', '2.7.0')).toBe('minor')
    expect(bumpKind('2.6.5', '2.6.6')).toBe('patch')
    expect(bumpKind('4', '8')).toBe('major')
    expect(bumpKind('0.32.2', '0.33.0')).toBe('major')
    expect(bumpKind('0.32.2', '0.32.3')).toBe('minor')
    expect(bumpKind('10.0.26100.4654', '10.0.28000.2957')).toBe('patch')
    expect(bumpKind('v1.2.3', 'v1.3.0')).toBe('minor')
    expect(bumpKind('latest', '1.0.0')).toBe('unknown')
  })
})

describe('parseBumps (ADEV-482)', () => {
  it('reads a grouped update from its summary lines and ignores the release notes', () => {
    expect(parseBumps(pr()).map(bump => [bump.dependency, bump.kind])).toEqual([
      ['Microsoft.Windows.SDK.BuildTools', 'patch'],
      ['Microsoft.WindowsAppSDK', 'minor'],
    ])
  })

  it('reads a single update from its title and body once', () => {
    const bumps = parseBumps({
      title: 'Bump uniffi from 0.32.2 to 0.33.0 in /core',
      body: 'Bumps [uniffi](https://github.com/mozilla/uniffi-rs) from 0.32.2 to 0.33.0.\n<details>…</details>',
    })
    expect(bumps).toEqual([{ dependency: 'uniffi', from: '0.32.2', to: '0.33.0', kind: 'major' }])
  })
})

describe('dependabotVerdict (ADEV-482)', () => {
  it('lands a green, clean minor/patch update with no workflow change (windows#36 once green)', () => {
    expect(dependabotVerdict(pr())).toEqual({ action: 'land' })
  })

  it('sends a red update to an agent to fix (windows#36 today)', () => {
    const verdict = dependabotVerdict(pr({ checks: [...green, { name: 'lockfiles', bucket: 'fail' }], mergeStateStatus: 'UNSTABLE' }))
    expect(verdict).toEqual({ action: 'fix', why: 'failing: lockfiles' })
  })

  it('waits while checks run or report nothing', () => {
    expect(dependabotVerdict(pr({ checks: [...green, { name: 'Mac Tests', bucket: 'pending' }] })).action).toBe('wait')
    expect(dependabotVerdict(pr({ checks: [] })).action).toBe('wait')
    expect(dependabotVerdict(pr({ mergeStateStatus: 'UNKNOWN' })).action).toBe('wait')
  })

  it('asks a person for a workflow change or a major update (windows#29)', () => {
    const verdict = dependabotVerdict(pr({
      number: 29,
      title: 'Bump actions/download-artifact from 4 to 8',
      body: 'Bumps [actions/download-artifact](https://github.com/actions/download-artifact) from 4 to 8.',
      headRefName: 'dependabot/github_actions/actions/download-artifact-8',
      files: [{ path: '.github/workflows/release.yml' }],
      mergeStateStatus: 'UNKNOWN',
    }))
    expect(verdict.action).toBe('person')
    expect(verdict.action === 'person' && verdict.why).toContain('.github/')
    expect(verdict.action === 'person' && verdict.why).toContain('major')
  })

  it('asks a person for a 0.x minor (ios#553 uniffi 0.32 → 0.33)', () => {
    const verdict = dependabotVerdict(pr({ title: 'Bump uniffi from 0.32.2 to 0.33.0 in /core', body: '' }))
    expect(verdict.action).toBe('person')
  })

  it('asks a person when it cannot read the version change', () => {
    expect(dependabotVerdict(pr({ title: 'Bump the deps group', body: 'stuff' })).action).toBe('person')
  })

  it('never touches a PR that is not Dependabot\'s, a fork, a draft, or into another branch', () => {
    expect(dependabotVerdict(pr({ author: { login: 'someone' } })).action).toBe('ignore')
    expect(dependabotVerdict(pr({ headRefName: 'agent/claude/ADEV-1' })).action).toBe('ignore')
    expect(dependabotVerdict(pr({ isCrossRepository: true })).action).toBe('ignore')
    expect(dependabotVerdict(pr({ isDraft: true })).action).toBe('ignore')
    expect(dependabotVerdict(pr({ baseRefName: 'release' })).action).toBe('ignore')
  })

  it('sends a conflicting update to an agent', () => {
    expect(dependabotVerdict(pr({ mergeStateStatus: 'DIRTY' }))).toEqual({ action: 'fix', why: 'it conflicts with main' })
  })
})

describe('astrid-web Dependabot PRs (ADEV-813)', () => {
  const WEB = 'Graceful-Tools/astrid-web'
  const actionsBump = pr({
    number: 1261,
    title: 'Bump actions/setup-node from 7.1.0 to 7.2.0',
    body: 'Bumps [actions/setup-node](https://github.com/actions/setup-node) from 7.1.0 to 7.2.0.',
    headRefName: 'dependabot/github_actions/actions/setup-node-7.2.0',
    files: [{ path: '.github/workflows/agent-ship.yml' }],
  })
  const globMajor = pr({
    number: 1264,
    title: 'Bump glob from 14.0.6 to 15.0.0',
    body: 'Bumps [glob](https://github.com/isaacs/node-glob) from 14.0.6 to 15.0.0.',
    headRefName: 'dependabot/npm_and_yarn/glob-15.0.0',
    files: [{ path: 'package.json' }, { path: 'package-lock.json' }],
  })

  it('leaves a green minor/patch to dependabot-auto-merge.yml, so the two never race', () => {
    expect(dependabotVerdictFor(WEB, pr()).action).toBe('ignore')
    expect(dependabotVerdictFor('Graceful-Tools/astrid-windows', pr())).toEqual({ action: 'land' })
  })

  it('still asks a person for a web major (#1264) or an Actions bump (#1261), and sends a red one to fix', () => {
    expect(dependabotVerdictFor(WEB, globMajor).action).toBe('person')
    expect(dependabotVerdictFor(WEB, actionsBump).action).toBe('person')
    expect(dependabotVerdictFor(WEB, pr({ checks: [{ name: 'unit', bucket: 'fail' }] })).action).toBe('fix')
  })

  it('leaves a web 0.x minor to dependabot-auto-merge.yml, which merges it, instead of racing it with a card', () => {
    const zeroMinor = pr({
      title: 'Bump left-pad from 0.32.2 to 0.33.0',
      body: 'Bumps [left-pad](https://github.com/x/left-pad) from 0.32.2 to 0.33.0.',
      headRefName: 'dependabot/npm_and_yarn/left-pad-0.33.0',
    })
    expect(dependabotVerdict(zeroMinor).action).toBe('person')
    expect(autoMergeWorkflowLands(zeroMinor)).toBe(true)
    expect(dependabotVerdictFor(WEB, zeroMinor).action).toBe('ignore')
    expect(dependabotVerdictFor('Graceful-Tools/astrid-windows', zeroMinor).action).toBe('person')
    expect(autoMergeWorkflowLands(globMajor)).toBe(false)
    expect(autoMergeWorkflowLands(actionsBump)).toBe(false)
  })

  it('moves a merged PR\'s task to Testing for a person, and completes only a closed one', () => {
    expect(dependabotTaskOnClose('MERGED')).toBe('testing')
    expect(dependabotTaskOnClose('CLOSED')).toBe('complete')
  })

  it('asks for another ship pass only when a web update landed, since the job token starts no deploy', () => {
    expect(shipPassNeeded(['Graceful-Tools/astrid-web#1264'])).toBe(true)
    expect(shipPassNeeded(['Graceful-Tools/astrid-windows#36'])).toBe(false)
    expect(shipPassNeeded([])).toBe(false)
  })

  // Task fc64d051 (ADEV-813), the security review's note: the deploy pass this step starts must
  // continue the run's chain, not begin a new one at 0, or CHAIN_LIMIT never binds a chain that
  // passes through here.
  it('task fc64d051: the deploy pass continues the chain depth and stops at the chain limit', () => {
    const dispatch = (inputs: unknown) => JSON.stringify({ inputs })
    expect(nextChainDepth(dispatch({ dry_run: 'false', chain_depth: '4' }))).toBe(5)
    expect(nextChainDepth(dispatch({ chain_depth: 7 }))).toBe(8)
    expect(nextChainDepth(JSON.stringify({ check_suite: {} }))).toBe(1)
    expect(nextChainDepth(undefined)).toBe(1)
    expect(nextChainDepth(dispatch({ chain_depth: '29' }))).toBe(30)
    expect(nextChainDepth(dispatch({ chain_depth: '30' }))).toBeNull()
    expect(nextChainDepth(dispatch({ chain_depth: 'x' }))).toBeNull()
    expect(nextChainDepth('not json')).toBeNull()
  })

  it('task fc64d051: the script passes nextChainDepth, never a literal chain_depth=0 (source shape)', () => {
    const script = readFileSync(join(process.cwd(), 'scripts/land-dependabot.ts'), 'utf8')
    expect(script).not.toContain("'chain_depth=0'")
    expect(script).toContain('nextChainDepth(')
  })

  it('the script moves merged tasks to Testing and starts the deploy pass (source shape)', () => {
    const script = readFileSync(join(process.cwd(), 'scripts/land-dependabot.ts'), 'utf8')
    expect(script).toContain('dependabotTaskOnClose(state)')
    expect(script).toContain('shipPassNeeded(landed)')
    expect(script).not.toMatch(/landed \$\{ref\} \(\$\{pr\.headRefOid\}\)\.`\)\n\s*if \(await api\.complete/)
  })

  it('uses the job token for web, the lander token for a web workflow change, the sibling token elsewhere', () => {
    const env = { GH_TOKEN: 'job', ASTRID_SIBLING_GH_TOKEN: 'sibling', ASTRID_LANDER_GH_TOKEN: 'lander' }
    expect(dependabotGhToken(WEB, env)).toBe('job')
    expect(dependabotGhToken(WEB, env, globMajor)).toBe('job')
    expect(dependabotGhToken(WEB, env, actionsBump)).toBe('lander')
    expect(dependabotGhToken(WEB, { GH_TOKEN: 'job' }, actionsBump)).toBeNull()
    expect(dependabotGhToken('Graceful-Tools/astrid-ios', env, actionsBump)).toBe('sibling')
    expect(dependabotGhToken('Graceful-Tools/astrid-ios', { GH_TOKEN: 'job' })).toBeNull()
  })

  it('ADEV-1129: re-reads an approved PR\'s merge state when the merging token is not the listing token (#1437)', () => {
    const env = { GH_TOKEN: 'job', ASTRID_LANDER_GH_TOKEN: 'lander' }
    expect(mergeTokenDiffersFromRead(WEB, env, actionsBump)).toBe(true)
    expect(mergeTokenDiffersFromRead(WEB, env, globMajor)).toBe(false)
    expect(mergeTokenDiffersFromRead('Graceful-Tools/astrid-ios', { ASTRID_SIBLING_GH_TOKEN: 's' }, actionsBump)).toBe(false)
    expect(mergeTokenDiffersFromRead(WEB, { GH_TOKEN: 'job' }, actionsBump)).toBe(false)
  })

  it('ADEV-1129: an approved PR still waiting is held by the board owner in Doing, out of every worker queue', () => {
    expect(approvedWaitHandover({ lists: [{ ownerId: 'jon' }] })).toEqual({ assigneeId: 'jon', statusRole: 'doing' })
    expect(approvedWaitHandover({ lists: [] })).toBeNull()
  })

  it('ADEV-1129: the script decides on the merging token\'s state and keeps --match-head-commit (source shape)', () => {
    const script = readFileSync(join(process.cwd(), 'scripts/land-dependabot.ts'), 'utf8')
    expect(script).toContain('mergeTokenDiffersFromRead(')
    expect(script).toContain('approvedWaitHandover(')
    expect(script).toContain("'--match-head-commit'")
  })
})

describe('one board task per PR (ADEV-482)', () => {
  it('finds the open task by its title key, not a completed one or another repo\'s', () => {
    const title = dependabotTaskTitle('Graceful-Tools/astrid-windows', { number: 36, title: 'Bump X' })
    expect(title).toBe('[dependabot] astrid-windows#36: Bump X')
    const tasks = [
      { id: 'old', title, completed: true },
      { id: 'ios', title: '[dependabot] astrid-ios#36: Bump Y', completed: false },
      { id: 'open', title, completed: false },
    ]
    expect(findDependabotTask(tasks, 'Graceful-Tools/astrid-windows', 36)?.id).toBe('open')
    expect(findDependabotTask(tasks, 'Graceful-Tools/astrid-windows', 3)).toBeNull()
    expect(dependabotTaskRef(title)).toEqual({ repoName: 'astrid-windows', number: 36 })
    expect(dependabotTaskRef('Some other task')).toBeNull()
  })
})

describe('astrid-android agent handoffs land from the ship run (ADEV-482)', () => {
  const workflow = readFileSync(join(process.cwd(), '.github/workflows/agent-ship.yml'), 'utf8')

  it('the ship run lands Android handoffs against the Android board, with the sibling token', () => {
    expect(workflow).toMatch(/repositories: astrid-core,astrid-ios,astrid-windows,astrid-android,astrid-vscode,astrid-code/)
    expect(workflow).toContain('--merge-repo "Graceful-Tools/astrid-vscode=${ASTRID_CODE_LIST_ID}"')
    expect(workflow).toContain('--merge-repo "Graceful-Tools/astrid-android=${ASTRID_ANDROID_LIST_ID}"')
    expect(workflow).toContain('scripts/land-dependabot.ts')
  })

  it('ADEV-813: web Dependabot majors and Actions bumps reach the lander too', () => {
    const step = workflow.slice(workflow.indexOf('npx tsx scripts/land-dependabot.ts'))
    expect(step.slice(0, step.indexOf('\n            "${FLAGS[@]}"'))).toContain('--repo Graceful-Tools/astrid-web')
  })

  it('an Android task completes with words that fit Android, not core', () => {
    const android = mergedCompletionComment({ repo: 'Graceful-Tools/astrid-android', number: 8, sha: SHA, mergeSha: 'b'.repeat(40) })
    expect(android).not.toContain('astrid-core')
    expect(android).toContain('its own release')
    const core = mergedCompletionComment({ repo: CORE_REPO, number: 1, sha: SHA, mergeSha: 'b'.repeat(40) })
    expect(core).toContain('pin bump')
  })
})
