import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runWorkflowStep, workflowStep } from '../utils/workflow-step'
const require = createRequire(import.meta.url)
const yaml = require('js-yaml')
const read = (path: string) => readFileSync(path, 'utf8')
const AGENT_RUN = '.github/workflows/agent-run.yml'
const VERDICT = 'Fail the run unless the agent reports OK or SKIPPED'
const PRESERVE = 'Preserve unfinished work'

describe('cloud agent lifecycle wiring', () => {
  it('AWTD-1383: keeps live Copilot activation checks out of pull-request setup validation', () => {
    const workflow = yaml.load(read('.github/workflows/copilot-setup-steps.yml'))
    const steps = workflow.jobs['copilot-setup-steps'].steps
    const activation = steps.find((step: { name?: string }) => step.name === 'Verify polling activation without mutating tasks')
    expect(activation.if).toBe("github.event_name != 'pull_request'")
    expect(activation.run).toContain('--require-polling')
    expect(activation.run).toContain('--dry-run --no-write-seen')
    expect(activation['continue-on-error']).toBeUndefined()
    expect(steps.find((step: { name?: string }) => step.name === 'Build Astrid MCP transport').if).toBeUndefined()
  })
  it('ADEV-369: cloud agent allowlist cannot merge PRs or run arbitrary node', () => {
    const line = read(AGENT_RUN).split('\n').find((l) => l.includes('--allowedTools'))
    expect(line).toBeDefined()
    const tools = line!.match(/--allowedTools "([^"]*)"/)![1].split(',')
    const bash = tools.filter((t) => t.startsWith('Bash(')).map((t) => t.slice(5, -1))
    // A pattern can run a command when its wildcard prefix covers it.
    const covers = (pattern: string, command: string) =>
      pattern.endsWith('*') ? command.startsWith(pattern.slice(0, -1)) : pattern === command
    for (const command of ['gh pr merge 1', 'gh pr merge --auto 1', 'gh pr close 1', 'gh pr edit 1']) {
      expect(bash.filter((p) => covers(p, command)), command).toEqual([])
    }
    for (const sub of ['create', 'view', 'list', 'checks', 'comment']) {
      expect(bash.some((p) => covers(p, `gh pr ${sub} 1`)), sub).toBe(true)
    }
    expect(bash).not.toContain('node *')
    expect(bash.filter((p) => covers(p, 'node -e "1"'))).toEqual([])
    expect(bash).toContain('node scripts/*')
  })
  it('keeps workers production-free with bounded runs and durable outcomes', () => {
    const source = read('.github/workflows/agent-run.yml')
    const workflow = yaml.load(source)
    expect(workflow.permissions).toEqual({})
    expect(workflow.jobs.run.permissions.actions).toBe('read')
    expect(workflow.jobs.run.environment).toBe('agent')
    expect(workflow.jobs.run['timeout-minutes']).toBe(115)
    expect(source).toContain('--require-polling')
    expect(source).toContain('--include-unassigned')
    expect(source).toContain('--no-write-seen')
    expect(source).toContain('--seen-keys-file .agent-output/wake-keys.json')
    expect(source).toContain('actions/cache/save@')
    expect(source).toContain('restore-cloud-wake-state.ts')
    expect(source).toContain('release-stuck-doing.ts --agent')
    expect(source).toContain('--cloud-agent "${AGENT}"')
    expect(source).not.toContain('land-and-deploy.ts')
    expect(source).toContain('mcp__astrid__*')
  })
  it('AWTD-1363: runs on a schedule, and a scheduled run (no inputs) is a claude-code run', () => {
    const source = read('.github/workflows/agent-run.yml')
    const workflow = yaml.load(source)
    expect(workflow.on.schedule).toEqual([{ cron: '5,35 * * * *' }])
    // A schedule event carries no inputs: every read of the harness must default,
    // or the run names no harness and neither Run step's `if` matches.
    expect(source).not.toMatch(/inputs\.harness(?! \|\| 'claude-code')/)
    expect(workflow.jobs.run.env.ASTRID_FIXALL_HARNESS).toBe("${{ (inputs.harness || 'claude-code') }}")
  })
  it('fails the run when the agent itself reports it did not finish', () => {
    // Smoke test 2 (AWTD-1366) pushed its branch, could not open the PR
    // ("Resource not accessible by personal access token"), said RESULT: PARTIAL,
    // and the job still went green, so the Actions list showed a working loop.
    const source = read('.github/workflows/agent-run.yml')
    const steps = yaml.load(source).jobs.run.steps
    for (const name of ['Run Claude Code', 'Run Codex']) {
      const step = steps.find((s: { name?: string }) => s.name === name)
      expect(step.run, name).toContain('tee .agent-output/agent-transcript.txt')
      expect(step.run, name).toContain('set -o pipefail')
    }
    // What the verdict and preserve steps DO is executed below; here, only
    // when they run, which executing the script cannot show.
    const verdict = steps.find((s: { name?: string }) => s.name === VERDICT)
    expect(verdict.if).toBe("${{ !inputs.dry_run && steps.take.outputs.go == 'true' }}")
    const preserve = steps.find((s: { name?: string }) => s.name === PRESERVE)
    expect(preserve.if).toBe("${{ always() && !inputs.dry_run && steps.take.outputs.go == 'true' }}")
    expect(read('.github/agent-run-prompt.md')).toMatch(/^RESULT: OK \| SKIPPED \| PARTIAL \| FAILED/m)
  })
  it('a task already fixed on main is handed off as OK, not PARTIAL', () => {
    // 2026-11-09: a cloud run took the digest-timezone task after its fix had merged
    // and shipped, found nothing to write, said RESULT: PARTIAL, and the run went red
    // although the runner then completed the task from its AWAITING-DEPLOY marker.
    const prompt = read('.github/agent-run-prompt.md')
    expect(prompt).toContain('already on `main`')
    expect(prompt).toMatch(/AWAITING-DEPLOY: <the origin\/main sha/)
    expect(prompt).toMatch(/say `RESULT: OK`, not\s+PARTIAL/)
  })
  it('AWTD-1410: prepares the database once, with the real migrations', () => {
    // agent-setup pushed the schema and agent-run then ran `migrate deploy` on
    // the same database, which refuses a schema with no migration history
    // (P3005). Every scheduled run with work failed before the agent started.
    const setup = read('.github/actions/agent-setup/action.yml')
    expect(setup).toContain('prisma migrate deploy')
    expect(setup).not.toMatch(/^\s*npx prisma db push/m)
    const agentRun = read('.github/workflows/agent-run.yml')
    expect(agentRun).not.toMatch(/^\s*npx prisma (migrate deploy|db push)/m)
  })
  it('gives deterministic shipping separate authority and an opt-in schedule', () => {
    const source = read('.github/workflows/agent-ship.yml')
    const workflow = yaml.load(source)
    expect(workflow.permissions.actions).toBe('write')
    expect(workflow.jobs.ship.environment).toBe('release')
    expect(workflow.on.workflow_dispatch.inputs.dry_run.default).toBe(true)
    expect(workflow.jobs.ship.if).toContain("vars.ASTRID_SHIP_ENABLED == 'true'")
    // ADEV-378: a pass lands up to MAX_LAND green PRs and deploys once (landBatch keeps a
    // migration alone), and the job retries in-run within a time budget instead of
    // dispatching a fresh run (and a fresh npm ci) for every wait.
    expect(workflow.jobs.ship.steps.find((s: { id?: string }) => s.id === 'land').env.MAX_LAND).toBe(4)
    expect(source).toContain('--max-land "${MAX_LAND}"')
    expect(source).toContain('BUDGET_SECONDS')
    expect(source).not.toContain('--include-hand-opened')
    expect(source).not.toContain('--gate')
  })
  it('AWTD-1383: dispatches the built-in native Copilot bridge, never a replacement CLI worker', () => {
    const source = read('.github/workflows/native-copilot-bridge.yml')
    const workflow = yaml.load(source)
    expect(workflow.permissions).toEqual({ contents: 'read' })
    expect(workflow.jobs.bridge.environment).toBe('copilot-bridge')
    expect(workflow.jobs.bridge.if).toContain("vars.ASTRID_NATIVE_COPILOT_ENABLED == 'true'")
    expect(workflow.on.workflow_dispatch.inputs.dry_run.default).toBe(true)
    expect(source).toContain('secrets.COPILOT_DISPATCH_TOKEN')
    expect(source).not.toContain('github.token')
    expect(read('.github/workflows/agent-run.yml')).not.toContain('COPILOT_GITHUB_TOKEN')
    expect(read('.github/workflows/agent-run.yml')).not.toContain('Run Copilot CLI')
  })
  it('refuses a main-ref race before production migrations without bypassing existing gates', () => {
    const source = read('.github/workflows/production-deployment.yml')
    expect(source.match(/test "\$\{EXPECTED_SHA\}" = "\$\{GITHUB_SHA\}"/g)).toHaveLength(2)
    expect(read('scripts/land-and-deploy.ts')).toContain('`expected_sha=${sha}`')
    expect(read('scripts/land-and-deploy.ts')).toContain("'--match-head-commit', pr.headRefOid")
  })
})

/**
 * AWTD-1424: the verdict and preserve-work steps, executed. Their job env
 * (ASTRID_FIXALL_HARNESS, GITHUB_RUN_ID) is supplied as the workflow would.
 */
describe('agent-run verdict step, executed', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-run-verdict-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const verdictFor = (transcript: string | null) => {
    if (transcript !== null) {
      mkdirSync(join(dir, '.agent-output'))
      writeFileSync(join(dir, '.agent-output', 'agent-transcript.txt'), transcript)
    }
    const output = join(dir, 'github-output')
    writeFileSync(output, '')
    return runWorkflowStep(workflowStep(AGENT_RUN, 'run', VERDICT), { cwd: dir, env: { GITHUB_OUTPUT: output } })
  }
  const verdictOutput = () => read(join(dir, 'github-output'))

  it.each([
    ['RESULT: OK — AWTD-1 merged-ready, PR #9\n'],
    ['RESULT: SKIPPED — nothing Ready\n'],
    ['RESULT: OK\n'],
  ])('passes when the agent reports %s', transcript => {
    expect(verdictFor(`working...\n${transcript}`).status).toBe(0)
  })

  it.each([
    ['PARTIAL', 'RESULT: PARTIAL — pushed, PR not opened\n'],
    ['FAILED', 'RESULT: FAILED — tests red\n'],
    ['no RESULT line', 'did some work and stopped\n'],
    ['RESULT only mid-line', 'I will print RESULT: OK at the end\n'],
    ['an empty transcript', ''],
    // AWTD-1424: the prompt's own format line once passed as a green run.
    ['the prompt template echoed back', 'RESULT: OK | SKIPPED | PARTIAL | FAILED\n'],
    ['a word that merely starts with OK', 'RESULT: OKAY\n'],
  ])('fails on %s', (_label, transcript) => {
    const result = verdictFor(transcript)
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('::error::The agent did not finish')
  })

  it.each([
    ['RESULT: OK — AWTD-1 merged-ready, PR #9\n', 'OK'],
    ['RESULT: SKIPPED — nothing Ready\n', 'SKIPPED'],
    ['RESULT: OK\n', 'OK'],
  ])('tells the chain job the verdict word for %s', (transcript, word) => {
    expect(verdictFor(transcript).status).toBe(0)
    expect(verdictOutput()).toBe(`result=${word}\n`)
  })

  it('ADEV-26: a PARTIAL run stays red but tells the chain it made progress', () => {
    const result = verdictFor('RESULT: PARTIAL — ADEV-22 PR #826 open, one item left\n')
    expect(result.status).toBe(1)
    expect(verdictOutput()).toBe('result=PARTIAL\n')
  })

  it('fails when there is no transcript at all', () => {
    expect(verdictFor(null).status).toBe(1)
  })

  it('lets the LAST RESULT line decide', () => {
    expect(verdictFor('RESULT: OK\nmore work\nRESULT: PARTIAL — ran out of time\n').status).toBe(1)
    rmSync(join(dir, '.agent-output'), { recursive: true })
    expect(verdictFor('RESULT: FAILED\nretried\nRESULT: OK\n').status).toBe(0)
  })
})

describe('the prompt states core push access (ADEV-33)', () => {
  it('both harnesses get ASTRID_CORE_PUSH appended to the prompt, read by the runner', () => {
    const src = read(AGENT_RUN)
    const prompts = src.match(/"\$\(cat \.github\/agent-run-prompt\.md;[^\n]*ASTRID_CORE_PUSH:-0[^\n]*\)"/g) ?? []
    expect(prompts).toHaveLength(2)
    expect(src).not.toContain('"$(cat .github/agent-run-prompt.md)"')
  })
})

describe('the prompt states the runner-claimed task (ADEV-75)', () => {
  it('both harnesses get ASTRID_CLAIMED_TASK appended to the prompt, so a worker never re-claims its own task', () => {
    // Run 44102618950 slot 3 (2026-11-17): the runner claimed ADEV-61, the session ran
    // claim-next anyway, got NO_READY_TASK, said SKIPPED, and the release handed it back.
    const src = read(AGENT_RUN)
    const prompts = src.match(/"\$\(cat \.github\/agent-run-prompt\.md;[^\n]*ASTRID_CLAIMED_TASK:-[^\n]*\)"/g) ?? []
    expect(prompts).toHaveLength(2)
  })
})

describe('agent-run preserve-work step, executed', () => {
  let root: string
  let work: string
  let origin: string
  const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    ASTRID_FIXALL_HARNESS: 'claude-code', GITHUB_RUN_ID: '4242', GITHUB_RUN_ATTEMPT: '1' }
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: work, env: { ...process.env, ...env }, encoding: 'utf8' }).trim()
  const remoteHeads = () =>
    execFileSync('git', ['--git-dir', origin, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'],
      { env: { ...process.env, ...env }, encoding: 'utf8' }).trim().split('\n').filter(Boolean)
  const preserve = () => runWorkflowStep(workflowStep(AGENT_RUN, 'run', PRESERVE), { cwd: work, env })
  let base: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agent-run-preserve-'))
    work = join(root, 'work')
    origin = join(root, 'origin.git')
    mkdirSync(work)
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env: { ...process.env, ...env } })
    git('init', '-q', '-b', 'main')
    git('config', 'user.name', 'Preserve test')
    git('config', 'user.email', 'preserve@example.test')
    git('config', 'commit.gpgsign', 'false')
    git('remote', 'add', 'origin', origin)
    // As in the repo: the run's own outputs are ignored, so the transcript
    // written by every run never reads as unfinished work.
    writeFileSync(join(work, '.gitignore'), '.agent-output/\n')
    writeFileSync(join(work, 'task.txt'), 'initial\n')
    git('add', '.')
    git('commit', '-qm', 'initial')
    git('push', '-q', '-u', 'origin', 'main')
    base = git('rev-parse', 'HEAD')
    mkdirSync(join(work, '.agent-output'))
    writeFileSync(join(work, '.agent-output', 'agent-transcript.txt'), 'RESULT: PARTIAL\n')
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('moves a dirty tree on main to agent/<harness>/recovery-<run id>-<attempt>, bundles it, and pushes it', () => {
    writeFileSync(join(work, 'task.txt'), 'unfinished work\n')
    writeFileSync(join(work, 'new.ts'), 'export {}\n')

    const result = preserve()
    expect(result.status, result.stderr).toBe(0)

    const branch = 'agent/claude-code/recovery-4242-1'
    const head = git('rev-parse', 'HEAD')
    expect(git('branch', '--show-current')).toBe(branch)
    expect(git('status', '--porcelain')).toBe('')
    expect(git('log', '-1', '--format=%s')).toBe('wip: agent run 4242 UNFINISHED, UNVERIFIED')
    expect(git('rev-parse', 'HEAD^')).toBe(base)
    expect(git('show', 'HEAD:new.ts')).toBe('export {}')
    // The bundle is the evidence the artifact upload keeps if the push fails.
    const bundle = join(work, '.agent-output', 'recovery.bundle')
    git('bundle', 'verify', '-q', bundle) // throws if the bundle is unusable
    expect(git('bundle', 'list-heads', bundle)).toContain(head)
    expect(readFileSync(join(work, '.agent-output', 'recovery-head.txt'), 'utf8').trim()).toBe(head)
    // Pushed to the recovery branch; main untouched.
    expect(remoteHeads().sort()).toEqual([`refs/heads/${branch} ${head}`, `refs/heads/main ${base}`].sort())
  })

  it('a re-run attempt preserves its own work instead of failing to push over attempt 1', () => {
    // Re-running a job keeps GITHUB_RUN_ID, so a branch named by run id alone
    // was already on the remote, and attempt 2's push was rejected.
    writeFileSync(join(work, 'task.txt'), 'attempt 1\n')
    expect(preserve().status).toBe(0)
    const first = git('rev-parse', 'HEAD')
    git('switch', '-q', 'main')
    git('reset', '-q', '--hard', base)
    writeFileSync(join(work, 'task.txt'), 'attempt 2\n')

    const result = runWorkflowStep(workflowStep(AGENT_RUN, 'run', PRESERVE), {
      cwd: work, env: { ...env, GITHUB_RUN_ATTEMPT: '2' },
    })
    expect(result.status, result.stderr).toBe(0)
    expect(remoteHeads().sort()).toEqual([
      `refs/heads/agent/claude-code/recovery-4242-1 ${first}`,
      `refs/heads/agent/claude-code/recovery-4242-2 ${git('rev-parse', 'HEAD')}`,
      `refs/heads/main ${base}`,
    ].sort())
  })

  it('ADEV-33: a task branch that moved on origin gets the work on a recovery branch, and the step stays green', () => {
    // Run 43888643418 (2026-11-16) said RESULT: OK, then its preserve step pushed
    // an unpushed local commit onto the task branch, which had moved on. The
    // non-fast-forward refusal turned the run red and skipped the chain.
    const task = 'agent/claude/ADEV-22-project-board-layout'
    git('switch', '-q', '-c', task)
    writeFileSync(join(work, 'task.txt'), 'pushed by an earlier run\n')
    git('commit', '-qam', 'earlier run')
    git('push', '-q', '-u', 'origin', task)
    const earlier = git('rev-parse', 'HEAD')
    // Origin moves on (a sibling run, or the PR branch updated)...
    git('reset', '-q', '--hard', base)
    writeFileSync(join(work, 'other.txt'), 'someone else\n')
    git('add', '.')
    git('commit', '-qm', 'someone else')
    git('push', '-q', '-f', 'origin', `HEAD:${task}`)
    const theirs = git('rev-parse', 'HEAD')
    // ...while this run holds its own local commit on the old tip.
    git('reset', '-q', '--hard', earlier)
    writeFileSync(join(work, 'task.txt'), 'this run, unpushed\n')
    git('commit', '-qam', 'this run')
    const mine = git('rev-parse', 'HEAD')

    const result = preserve()
    expect(result.status, result.stderr).toBe(0)
    expect(remoteHeads().sort()).toEqual([
      `refs/heads/${task} ${theirs}`, // never overwritten
      `refs/heads/agent/claude-code/recovery-4242-1 ${mine}`,
      `refs/heads/main ${base}`,
    ].sort())
  })

  it('does nothing with a clean, fully pushed tree', () => {
    const result = preserve()
    expect(result.status, result.stderr).toBe(0)

    expect(git('branch', '--show-current')).toBe('main')
    expect(git('rev-parse', 'HEAD')).toBe(base)
    expect(git('branch', '--list')).toBe('* main')
    expect(existsSync(join(work, '.agent-output', 'recovery.bundle'))).toBe(false)
    expect(existsSync(join(work, '.agent-output', 'recovery-head.txt'))).toBe(false)
    expect(remoteHeads()).toEqual([`refs/heads/main ${base}`])
  })
})

/**
 * GitHub created 10 of the ~100 scheduled agent runs from 10-29 to 10-31, so
 * the queue drained one task every four or five hours. A finished run starts
 * the next; an agent PR's CI finishing starts the ship.
 */
describe('the loop keeps itself going without the scheduler', () => {
  const CHAIN_STEP = 'Start the next run unless the chain is at its cap'
  const agentRun = () => yaml.load(read(AGENT_RUN))

  it('chains without actions: write, so no job here can dispatch a deploy', () => {
    const workflow = agentRun()
    expect(workflow.permissions).toEqual({})
    expect(workflow.jobs.run.permissions).toEqual({ contents: 'write', 'pull-requests': 'write', actions: 'read' })
    expect(workflow.jobs.chain.permissions).toEqual({})
    expect(workflow.jobs.chain.needs).toBe('run')
    // The agent's own token: Contents write is all a repository_dispatch needs,
    // and production-deployment.yml does not listen for one.
    // ADEV-364: minted per run from the Astrid Agent CI app, with Contents write only.
    const mint = workflow.jobs.chain.steps.find((s: { id?: string }) => s.id === 'app-token')
    expect(mint.with['permission-contents']).toBe('write')
    expect(Object.keys(mint.with).filter((k) => k.startsWith('permission-') && k !== 'permission-contents')).toEqual([])
    expect(JSON.stringify(workflow)).not.toMatch(/AGENT_GH_TOKEN/)
    // The token is an `agent` environment secret: the first chained run's gh
    // call failed with an empty GH_TOKEN because this job named no environment.
    expect(workflow.jobs.chain.environment).toBe(workflow.jobs.run.environment)
    expect(Object.keys(yaml.load(read('.github/workflows/production-deployment.yml')).on)).toEqual(['workflow_dispatch'])
    // No checkout: nothing the agent wrote runs here.
    expect(JSON.stringify(workflow.jobs.chain)).not.toContain('actions/checkout')
    // agent-run-next is the chain; astrid-wake is the server's opt-in event wake (AWTD-1556).
    expect(workflow.on.repository_dispatch.types).toEqual(['agent-run-next', 'astrid-wake'])
  })

  it('ADEV-26: chains once if any worker finished a task, from per-slot verdicts, not matrix outputs', () => {
    const workflow = agentRun()
    expect(workflow.jobs.chain.if).toBe(
      "${{ github.repository_owner == 'Graceful-Tools' && (!cancelled() && !inputs.dry_run && (inputs.harness || 'claude-code') == 'claude-code' && needs.run.result != 'skipped') }}")
    // A matrix job's outputs are last-writer-wins, so the chain must not read them.
    expect(workflow.jobs.run.outputs).toBeUndefined()
    expect(JSON.stringify(workflow.jobs.chain)).not.toContain('needs.run.outputs')
    expect(workflow.jobs.run.steps.find((s: { name?: string }) => s.name === VERDICT).id).toBe('verdict')
    const collect = workflow.jobs.chain.steps.find((s: { name?: string }) => s.name === "Collect the workers' verdicts")
    expect(collect.uses).toMatch(/^actions\/download-artifact@[0-9a-f]{40}$/)
    expect(collect.with.pattern).toBe('agent-verdict-claude-code-${{ github.run_id }}-slot-*')
    const record = workflow.jobs.run.steps.find((s: { name?: string }) => s.name === "Record this worker's verdict for the chain")
    expect(record.if).toBe("${{ !cancelled() && steps.verdict.outputs.result != '' }}")
    // Written by the runner outside .agent-output, which the agent can write.
    expect(record.run).toContain('${RUNNER_TEMP}/agent-verdict/result.txt')
    const upload = workflow.jobs.run.steps.find((s: { name?: string }) => s.name === "Upload this worker's verdict")
    expect(upload.with.name).toBe("agent-verdict-${{ (inputs.harness || 'claude-code') }}-${{ github.run_id }}-slot-${{ matrix.slot }}")
    expect(workflow.jobs.chain.env.DEPTH).toBe("${{ github.event.client_payload.chain_depth || '0' }}")
    // The schedule stays as the fallback that restarts an ended chain.
    expect(workflow.on.schedule).toEqual([{ cron: '5,35 * * * *' }])
  })

  describe('the chain step, executed', () => {
    let dir: string
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'agent-run-chain-'))
      writeFileSync(join(dir, 'gh'), '#!/bin/sh\necho "$@" >> "$(dirname "$0")/gh-calls"\n', { mode: 0o755 })
    })
    afterEach(() => rmSync(dir, { recursive: true, force: true }))
    /** `verdicts` maps a downloaded artifact dir (or '' for a lone artifact at the root) to its word. */
    const chain = (depth: string, max: string, verdicts: Record<string, string> = { 'agent-verdict-claude-code-1-slot-1': 'OK' }) => {
      const root = join(dir, 'verdicts')
      for (const [sub, word] of Object.entries(verdicts)) {
        mkdirSync(join(root, sub), { recursive: true })
        writeFileSync(join(root, sub, 'result.txt'), `${word}\n`)
      }
      const result = runWorkflowStep(workflowStep(AGENT_RUN, 'chain', CHAIN_STEP), {
        cwd: dir,
        env: { PATH: `${dir}:${process.env.PATH}`, GH_TOKEN: 'token', GH_REPO: 'Graceful-Tools/astrid-web', DEPTH: depth, MAX_CHAIN: max, VERDICTS: root },
      })
      const calls = existsSync(join(dir, 'gh-calls')) ? read(join(dir, 'gh-calls')).trim() : ''
      return { ...result, calls }
    }
    const DISPATCH_3 = 'api repos/Graceful-Tools/astrid-web/dispatches -f event_type=agent-run-next -F client_payload[chain_depth]=3'

    it('starts the next run one deeper', () => {
      const { status, calls } = chain('2', '8')
      expect(status).toBe(0)
      expect(calls).toBe(DISPATCH_3)
    })

    it('stops at the cap and leaves the rest to the schedule', () => {
      const { status, calls, stdout } = chain('8', '8')
      expect(status).toBe(0)
      expect(calls).toBe('')
      expect(stdout).toContain('the schedule takes over')
    })

    it('ADEV-26: one OK among SKIPPED workers chains, exactly once', () => {
      const { status, calls } = chain('2', '8', {
        'agent-verdict-claude-code-1-slot-1': 'SKIPPED',
        'agent-verdict-claude-code-1-slot-2': 'OK',
        'agent-verdict-claude-code-1-slot-3': 'OK',
      })
      expect(status).toBe(0)
      expect(calls).toBe(DISPATCH_3)
    })

    it('ADEV-26: a PARTIAL worker (progress, PR open) keeps the chain going', () => {
      expect(chain('2', '8', { 'agent-verdict-claude-code-1-slot-1': 'PARTIAL' }).calls).toBe(DISPATCH_3)
    })

    it('ADEV-26: a lone artifact downloaded to the root still counts', () => {
      expect(chain('2', '8', { '': 'OK' }).calls).toBe(DISPATCH_3)
    })

    it('ADEV-26: only SKIPPED, or no verdict at all (every worker red or idle), ends the chain', () => {
      const skipped = chain('2', '8', { 'agent-verdict-claude-code-1-slot-1': 'SKIPPED' })
      expect(skipped.status).toBe(0)
      expect(skipped.calls).toBe('')
      rmSync(join(dir, 'verdicts'), { recursive: true, force: true })
      const none = chain('2', '8', {})
      expect(none.status).toBe(0)
      expect(none.calls).toBe('')
      expect(none.stdout).toContain('No worker reported OK or PARTIAL')
    })
  })

  it('ships when an agent PR finishes CI, from main, for green runs only', () => {
    const workflow = yaml.load(read('.github/workflows/agent-ship.yml'))
    expect(workflow.on.workflow_run.types).toEqual(['completed'])
    expect(workflow.jobs.ship.if).toContain("github.event.workflow_run.conclusion == 'success'")
    expect(workflow.jobs.ship.if).toContain("startsWith(github.event.workflow_run.head_branch, 'agent/')")
    expect(workflow.jobs.ship.if).toContain("vars.ASTRID_SHIP_ENABLED == 'true'")
    // A dispatch defaults to a dry run; a workflow_run is a real one, like the schedule.
    expect(workflow.jobs.ship.env.DRY_RUN).toBe("${{ github.event_name == 'workflow_dispatch' && inputs.dry_run }}")
  })

  it('listens for workflows that exist, so a rename cannot silently stop shipping', () => {
    const names = readdirSync('.github/workflows')
      .filter(file => /\.ya?ml$/.test(file))
      .map(file => yaml.load(read(join('.github/workflows', file)))?.name)
    for (const name of yaml.load(read('.github/workflows/agent-ship.yml')).on.workflow_run.workflows) {
      expect(names, name).toContain(name)
    }
  })
})

/**
 * AWTD-1556: the server's opt-in event wake starts the same worker the cron
 * starts. The payload is a hint; the run still reads the queue and claims.
 */
describe('AWTD-1556: an astrid-wake dispatch starts the cron\'s worker', () => {
  const agentRun = () => yaml.load(read(AGENT_RUN))
  const LATENCY_STEP = 'Record wake latency'

  it('AWTD-1556: runs only for this harness\'s mailbox or an unassigned task, and keeps the queue read and claim', () => {
    const workflow = agentRun()
    expect(workflow.jobs.plan.if).toBe(
      `\${{ github.repository_owner == 'Graceful-Tools' && (github.event.action != 'astrid-wake' || contains(fromJSON('["claude","any"]'), github.event.client_payload.mailbox)) }}`)
    // No special path: the preflight that reads the queue is the same step for every trigger.
    const preflight = workflow.jobs.run.steps.find((s: { name?: string }) => s.name === 'Queue and inbox preflight')
    expect(preflight.if).toBeUndefined()
    // The payload never reaches a shell unquoted (zizmor template injection).
    expect(JSON.stringify(workflow.jobs.run.steps.map((s: { run?: string }) => s.run ?? ''))).not.toContain('client_payload')
  })

  it('AWTD-1556: records the event-to-queue-read latency for the canary report', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-run-wake-'))
    try {
      const summary = join(dir, 'summary.md')
      const eventAt = new Date(Date.now() - 42_000).toISOString()
      const result = runWorkflowStep(workflowStep(AGENT_RUN, 'run', LATENCY_STEP), {
        cwd: dir,
        env: { EVENT_AT: eventAt, WAKE_REASON: 'ready', WAKE_MAILBOX: 'claude', WORK: 'true', GITHUB_STEP_SUMMARY: summary },
      })
      expect(result.status).toBe(0)
      const row = JSON.parse(read(join(dir, '.agent-output', 'wake-latency.json')))
      expect(row).toMatchObject({ event_at: eventAt, reason: 'ready', mailbox: 'claude', work: true })
      expect(row.latency_seconds).toBeGreaterThanOrEqual(42)
      expect(row.latency_seconds).toBeLessThan(120)
      expect(read(summary)).toMatch(/^Wake latency: \d+s \(ready, claude, work=true\)/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

/**
 * AWTD-1682: the cloud worker can do astrid-core tasks. Core is cloned beside this
 * checkout (../astrid-core), the Rust toolchain is installed only when a candidate is a
 * core task, and the ship workflow lands core handoffs with a token that can write there.
 */
describe('AWTD-1682: the cloud worker does astrid-core tasks', () => {
  const steps = () => yaml.load(read(AGENT_RUN)).jobs.run.steps as Array<Record<string, any>>
  const step = (name: string) => steps().find(s => s.name === name)!
  const CORE_QUEUE = 'Does the queue hold an astrid-core task'

  it('AWTD-1682: clones astrid-core to the sibling path and checks push access with a clear error', () => {
    const checkout = step('Check out astrid-core beside this repo')
    expect(checkout.run).toContain('CORE_DIR="$(dirname "${GITHUB_WORKSPACE}")/astrid-core"')
    expect(checkout.run).toContain('ASTRID_CORE_DIR=${CORE_DIR}')
    expect(checkout.run).toContain("'!gh auth git-credential'")
    expect(checkout.run).toContain('push --dry-run')
    expect(checkout.run).toMatch(/::error::\$\{MESSAGE\}/)
    expect(checkout.run).toContain('Astrid Agent CI app is installed on it with Contents and Pull requests write')
    expect(yaml.load(read(AGENT_RUN)).jobs.run.env.ASTRID_CORE_REPO).toBe('Graceful-Tools/astrid-core')
  })

  it('AWTD-1682: installs the pinned toolchain, wasm target and cargo cache only for a core candidate', () => {
    for (const name of ['Install the astrid-core Rust toolchain', "Cache astrid-core's cargo build"]) {
      expect(step(name).if, name).toContain("steps.core-queue.outputs.core == 'true'")
    }
    const install = step('Install the astrid-core Rust toolchain')
    expect(install.run).toContain('rust-toolchain.toml')
    expect(install.run).toContain('--component clippy,rustfmt --target wasm32-unknown-unknown')
    // ADEV-411: GitHub's own cache action, SHA-pinned; no third-party action in this job.
    expect(step("Cache astrid-core's cargo build").uses).toMatch(/^actions\/cache@[0-9a-f]{40}$/)
    expect(step("Key astrid-core's cargo cache").if).toContain("steps.core-queue.outputs.core == 'true'")
    expect(read(AGENT_RUN)).not.toMatch(/Swatinem\/rust-cache/)
    // The agent may edit the core checkout and run cargo.
    const claude = step('Run Claude Code').run
    expect(claude).toContain('--add-dir "${ASTRID_CORE_DIR}"')
    expect(claude).toContain('Bash(cargo *)')
    // ADEV-89: core's size gate is a node script; without this an unattended run stalls on approval.
    // ADEV-369 narrowed ADEV-338's `node *` back to scripts/ only.
    expect(claude).toContain('Bash(node scripts/*)')
    expect(step('Preserve unfinished astrid-core work')['working-directory']).toBe('${{ env.ASTRID_CORE_DIR }}')
  })

  it.each([
    [[{ id: '1', title: '[core] Recurrence rule for Sundays' }], [], 'true'],
    [[{ id: '1', title: 'Fix the astrid-core pin bump' }], [], 'true'],
    [[], [{ id: '2', title: '[CORE] reply on rule', lastComment: { id: 'c' } }], 'true'],
    [[{ id: '1', title: '[web] Settings page spacing' }], [], 'false'],
    [[], [], 'false'],
  ])('AWTD-1682: decides core=%j from the preflight candidates', (queue, attention, expected) => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-run-core-'))
    try {
      mkdirSync(join(dir, '.agent-output'))
      writeFileSync(join(dir, '.agent-output', 'preflight.json'), JSON.stringify({
        version: 1, work: true, wakeKeys: [], snapshot: { empty: false, queue, attention: { tasks: attention, messages: [] } },
      }))
      const output = join(dir, 'github-output')
      writeFileSync(output, '')
      const result = runWorkflowStep(workflowStep(AGENT_RUN, 'run', CORE_QUEUE), { cwd: dir, env: { GITHUB_OUTPUT: output } })
      expect(result.status, result.stderr).toBe(0)
      expect(read(output)).toBe(`core=${expected}\n`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('AWTD-1682: the ship workflow lands core handoffs with a token that can write there', () => {
    const ship = yaml.load(read('.github/workflows/agent-ship.yml'))
    // ADEV-364: an Astrid Agent CI app token scoped to astrid-core, exported by a step.
    const mint = ship.jobs.ship.steps.find((s: { id?: string }) => s.id === 'core-token')
    expect(mint.with.repositories).toBe('astrid-core')
    expect(mint.with['permission-actions']).toBeUndefined()
    expect(read('.github/workflows/agent-ship.yml')).toContain('ASTRID_CORE_GH_TOKEN=${CORE_TOKEN}')
    expect(read('.github/workflows/agent-ship.yml')).toContain('--max-land "${MAX_LAND}" --core-repo Graceful-Tools/astrid-core')
  })

  it('ADEV-265: the ship workflow chains itself while PRs are landable or still in CI', () => {
    const ship = yaml.load(read('.github/workflows/agent-ship.yml'))
    const steps = ship.jobs.ship.steps as Array<Record<string, any>>
    expect(steps.find(s => s.run?.includes('land-and-deploy.ts'))?.id).toBe('land')
    const chain = steps.find(s => s.name?.startsWith('Chain the next run'))!
    expect(chain.if).toContain("steps.land.outputs.more == 'true'")
    expect(chain.if).toContain("steps.land.outputs.wait == 'true'")
    expect(chain.run).toContain('gh workflow run agent-ship.yml --ref main -f dry_run=false -f chain_depth=$((DEPTH + 1))')
    // Bounded: a PR whose CI never finishes cannot chain forever.
    expect(chain.env.CHAIN_LIMIT).toBeGreaterThan(0)
    expect(chain.run).toContain('-ge "${CHAIN_LIMIT}"')
    expect(ship.on.workflow_dispatch.inputs.chain_depth.default).toBe(0)
    const script = read('scripts/land-and-deploy.ts')
    // Progress guard: a PR that cannot land must not loop the `more` chain.
    expect(script).toContain('const more = progressed && (deferred.length > 0 || core.deferred > 0)')
    expect(script).toContain('const wait = waiting.length > 0 || core.waiting > 0')
  })

  it('ADEV-265: a skipped run cannot cancel a pending one (concurrency is on the job)', () => {
    const ship = yaml.load(read('.github/workflows/agent-ship.yml'))
    expect(ship.concurrency).toBeUndefined()
    expect(ship.jobs.ship.concurrency).toEqual({ group: 'astrid-web-ship', 'cancel-in-progress': false })
  })

  it('ADEV-265: a cloud worker finishing starts the ship job, which then watches a core PR', () => {
    const ship = yaml.load(read('.github/workflows/agent-ship.yml'))
    expect(ship.on.workflow_run.workflows).toContain('Agent Run')
    expect(yaml.load(read('.github/workflows/agent-run.yml')).name).toBe('Agent Run')
    expect(ship.jobs.ship.if).toContain("github.event.workflow_run.name == 'Agent Run'")
  })

  it('AWTD-1682: the runner prompt tells a core run how to hand off', () => {
    const prompt = read('.github/agent-run-prompt.md')
    expect(prompt).toContain('AWAITING-MERGE: Graceful-Tools/astrid-core#<n> <full pushed HEAD sha>')
    expect(prompt).toContain('$ASTRID_CORE_DIR')
    expect(read('docs/FIXALL_WEB.md')).toContain('AWAITING-MERGE: Graceful-Tools/astrid-core#<n>')
  })
})

/**
 * ADEV-26: N parallel cloud workers. A matrix over slots, one concurrency group per slot,
 * each worker on a different task, and only slot 1 on the inbox, the stale sweep and wake
 * state.
 */
describe('ADEV-26: parallel cloud workers', () => {
  const workflow = () => yaml.load(read(AGENT_RUN))
  const runStep = (name: string) => (workflow().jobs.run.steps as Array<Record<string, any>>).find(s => s.name === name)!
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-run-adev26-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  /** A fake `npx` that logs its arguments, writes FAKE_PREFLIGHT to any --output, and exits FAKE_STATUS. */
  const fakeNpx = (stdout = '') => {
    writeFileSync(join(dir, 'npx'), [
      '#!/bin/bash',
      'echo "$@" >> "$(dirname "$0")/npx-calls"',
      'args=("$@"); for i in "${!args[@]}"; do if [ "${args[$i]}" = --output ]; then printf "%s" "$FAKE_PREFLIGHT" > "${args[$((i+1))]}"; fi; done',
      `printf '%s' ${JSON.stringify(stdout)}`,
      'exit "${FAKE_STATUS:-0}"',
    ].join('\n'), { mode: 0o755 })
  }
  const outputs = (file: string) =>
    Object.fromEntries(read(file).trim().split('\n').filter(Boolean).map(l => l.split('=') as [string, string]))

  it('ADEV-26: N comes from ASTRID_AGENT_WORKERS (default 3), clamped to 1..10, one for a dry run', () => {
    const plan = workflow().jobs.plan
    expect(plan.permissions).toEqual({})
    expect(plan.steps[0].env.WORKERS).toBe("${{ vars.ASTRID_AGENT_WORKERS || '3' }}")
    const slots = (workers: string, dryRun = 'false') => {
      const output = join(dir, `out-${workers}-${dryRun}`)
      writeFileSync(output, '')
      const result = runWorkflowStep(workflowStep(AGENT_RUN, 'plan', 'Turn ASTRID_AGENT_WORKERS into worker slots'), {
        cwd: dir, env: { WORKERS: workers, DRY_RUN: dryRun, GITHUB_OUTPUT: output },
      })
      expect(result.status, result.stderr).toBe(0)
      return JSON.parse(outputs(output).slots)
    }
    expect(slots('3')).toEqual([1, 2, 3])
    expect(slots('1')).toEqual([1])
    expect(slots('0')).toEqual([1])
    expect(slots('lots')).toEqual([1])
    expect(slots('25')).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(slots('3', 'true')).toEqual([1])
  })

  it('ADEV-26: the run job is a fail-fast-off matrix with one concurrency group per slot, and no workflow-wide group', () => {
    const wf = workflow()
    expect(wf.concurrency).toBeUndefined()
    expect(wf.jobs.run.needs).toBe('plan')
    expect(wf.jobs.run.strategy).toEqual({ 'fail-fast': false, matrix: { slot: '${{ fromJSON(needs.plan.outputs.slots) }}' } })
    expect(wf.jobs.run.concurrency).toEqual({
      group: "agent-run-${{ (inputs.harness || 'claude-code') }}-worker-${{ matrix.slot }}", 'cancel-in-progress': false })
    // The note that explains why: GitHub keeps one pending run per concurrency group.
    expect(read(AGENT_RUN)).toMatch(/keeps only ONE pending run per\s+# concurrency group/)
  })

  it('ADEV-854: the slot groups are not the ones a ghost run held from 2026-12-10', () => {
    // Run 48584795446 sat in `waiting` on the agent environment with no pending approval, and
    // GitHub refused cancel, force-cancel, reject and delete. It kept every
    // agent-run-<harness>-slot-<n> group, so each later worker queued behind it and was replaced
    // by the next wake. A new group name is the only way past a run GitHub will not end.
    expect(workflow().jobs.run.concurrency.group).not.toMatch(/-slot-\$\{\{ matrix\.slot \}\}$/)
    expect(read(AGENT_RUN)).toMatch(/ADEV-854/)
  })

  it('ADEV-26: per-worker claims file and artifacts never collide', () => {
    const wf = workflow()
    expect(wf.jobs.run.env.ASTRID_AGENT_SLOT).toBe('${{ matrix.slot }}')
    expect(wf.jobs.run.env.ASTRID_FIXALL_CLAIMS_FILE).toBe('${{ github.workspace }}/.agent-output/claims-slot-${{ matrix.slot }}.txt')
    expect(runStep('Persist run outputs and recovery evidence').with.name)
      .toBe("agent-run-${{ (inputs.harness || 'claude-code') }}-${{ github.run_id }}-slot-${{ matrix.slot }}")
  })

  it("ADEV-26: wake state is slot 1's alone", () => {
    expect(runStep('Restore durable wake state').if).toBe('${{ matrix.slot == 1 }}')
    expect(runStep('Restore retained state when the cache was evicted').if).toContain('matrix.slot == 1')
    expect(runStep('Record wake outcome').if).toContain('matrix.slot == 1')
    expect(runStep('Persist durable wake state').if).toContain('matrix.slot == 1')
  })

  it('ADEV-26: the costly steps wait for this worker to hold a task', () => {
    for (const name of ['Build and verify Astrid MCP', 'Install Chromium for e2e', 'Run Claude Code', 'Run Codex',
      'Install the astrid-core Rust toolchain', VERDICT]) {
      expect(runStep(name).if, name).toContain("steps.take.outputs.go == 'true'")
    }
  })

  describe('the preflight, executed', () => {
    const preflight = (slot: string, snapshot: object, opts: { work: boolean; wakeKeys?: string[]; pinned?: string }) => {
      fakeNpx()
      mkdirSync(join(dir, '.agent-output'), { recursive: true })
      const output = join(dir, 'github-output')
      writeFileSync(output, '')
      const result = runWorkflowStep(workflowStep(AGENT_RUN, 'run', 'Queue and inbox preflight'), {
        cwd: dir,
        env: {
          PATH: `${dir}:${process.env.PATH}`, DRY_RUN: 'false', GITHUB_OUTPUT: output, PINNED_TASK: opts.pinned ?? '',
          GH_TOKEN: 'token', ASTRID_FIXALL_HARNESS: 'claude-code', ASTRID_OAUTH_LIST_ID: 'board', ASTRID_AGENT_SLOT: slot,
          FAKE_PREFLIGHT: JSON.stringify({ version: 1, work: opts.work, wakeKeys: opts.wakeKeys ?? [], snapshot }),
        },
      })
      expect(result.status, result.stderr).toBe(0)
      return {
        work: outputs(output).work,
        keys: JSON.parse(read(join(dir, '.agent-output', 'wake-keys.json'))),
        calls: read(join(dir, 'npx-calls')),
      }
    }
    const queue = (n: number) => ({ empty: n === 0, queue: Array.from({ length: n }, (_, i) => ({ id: `t${i}` })) })

    it('ADEV-26: slot 1 follows the full verdict and keeps the wake keys', () => {
      const r = preflight('1', queue(0), { work: true, wakeKeys: ['comment:c1'] })
      expect(r.work).toBe('true')
      expect(r.keys).toEqual(['comment:c1'])
    })

    it('ADEV-26: another slot works only Ready tasks, never the inbox, and carries no wake keys', () => {
      expect(preflight('2', queue(1), { work: true, wakeKeys: ['comment:c1'] })).toMatchObject({ work: 'true', keys: [] })
      expect(preflight('3', queue(0), { work: true, wakeKeys: ['comment:c1'] })).toMatchObject({ work: 'false', keys: [] })
    })

    const PINNED_ID = '3f2a77c1-0b4e-4d6a-9c1e-2b7d8e9f0a12'
    it('ADEV-88: a pinned task_id works on slot 2 even with an empty queue, and nowhere else', () => {
      expect(preflight('2', queue(0), { work: false, pinned: PINNED_ID }).work).toBe('true')
      expect(preflight('1', queue(3), { work: true, pinned: PINNED_ID }).work).toBe('false')
      expect(preflight('3', queue(3), { work: false, pinned: PINNED_ID }).work).toBe('false')
    })

    it('ADEV-88: task_id must be a task uuid (the status script and the claim route both take one)', () => {
      const result = runWorkflowStep(workflowStep(AGENT_RUN, 'run', 'Queue and inbox preflight'), {
        cwd: dir,
        env: { PATH: process.env.PATH ?? '', PINNED_TASK: 'ADEV-88', DRY_RUN: 'false', GITHUB_OUTPUT: join(dir, 'github-output') },
      })
      expect(result.status).not.toBe(0)
      expect(result.stdout + result.stderr).toContain('task_id must be a task uuid')
    })

    it('ADEV-26: only slot 1 runs the stale-Doing sweep, so a task is never released twice', () => {
      expect(preflight('1', queue(1), { work: true }).calls).toContain('release-stuck-doing.ts')
      rmSync(join(dir, 'npx-calls'))
      expect(preflight('2', queue(1), { work: true }).calls).not.toContain('release-stuck-doing.ts')
    })
  })

  describe('the take step, executed', () => {
    const take = (slot: string, stdout: string, status: string) => {
      fakeNpx(stdout)
      mkdirSync(join(dir, '.agent-output'), { recursive: true })
      const output = join(dir, 'github-output')
      const githubEnv = join(dir, 'github-env')
      writeFileSync(output, '')
      writeFileSync(githubEnv, '')
      const result = runWorkflowStep(workflowStep(AGENT_RUN, 'run', "Take this worker's task"), {
        cwd: dir,
        env: { PATH: `${dir}:${process.env.PATH}`, AGENT: 'claude', ASTRID_OAUTH_LIST_ID: 'board', ASTRID_AGENT_SLOT: slot,
          USE_RUNNER: '', FAKE_STATUS: status, GITHUB_OUTPUT: output, GITHUB_ENV: githubEnv },
      })
      const calls = join(dir, 'npx-calls')
      return { ...result, out: read(output), exported: read(githubEnv), called: existsSync(calls) ? read(calls) : '' }
    }

    it('ADEV-26: slot 1 claims inside its session, through the same script', () => {
      const r = take('1', '', '0')
      expect(r.status).toBe(0)
      expect(r.out).toBe('go=true\n')
      expect(r.called).toBe('')
      expect(read('.github/agent-run-prompt.md'))
        .toContain('npx tsx scripts/claim-next-fixall-task.ts --agent <your mailbox> --list "$ASTRID_OAUTH_LIST_ID"')
    })

    it('ADEV-86: use_runner defers slots 2..N to astrid-agent run, and is off unless dispatched on', () => {
      const workflow = yaml.load(read('.github/workflows/agent-run.yml'))
      expect(workflow.on.workflow_dispatch.inputs.use_runner).toMatchObject({ default: false, type: 'boolean' })
      fakeNpx('')
      mkdirSync(join(dir, '.agent-output'), { recursive: true })
      const output = join(dir, 'github-output')
      writeFileSync(output, '')
      const result = runWorkflowStep(workflowStep(AGENT_RUN, 'run', "Take this worker's task"), {
        cwd: dir,
        env: { PATH: `${dir}:${process.env.PATH}`, AGENT: 'claude', ASTRID_OAUTH_LIST_ID: 'board', ASTRID_AGENT_SLOT: '2',
          USE_RUNNER: 'true', GITHUB_OUTPUT: output, GITHUB_ENV: join(dir, 'github-env') },
      })
      expect(result.status, result.stderr).toBe(0)
      expect(read(output)).toBe('go=true\n')
      expect(existsSync(join(dir, 'npx-calls'))).toBe(false)
      const run = workflowStep(AGENT_RUN, 'run', 'Run Claude Code').run as string
      expect(run).toContain('astrid-agent run --agent "${HEARTBEAT_AGENT}"')
      expect(run).toContain('--fixall --harness custom')
      expect(run).toContain('ASTRID_TASK_ID:-')
      // The runner spawns --command through /bin/sh (dash on Ubuntu), which drops the
      // BASH_FUNC_* variable `export -f` relies on: hand bash a script file instead.
      expect(run).not.toContain('export -f')
      expect(run).toContain('declare -f run_claude > "${RUNNER_TEMP}/run-claude.sh"')
      expect(run).toContain('--command "bash')
      expect(run).toContain('run-claude.sh')
    })

    it('ADEV-88: a task_id dispatch input pins the task slot 2 runs, and the other slots stand down', () => {
      const workflow = yaml.load(read('.github/workflows/agent-run.yml'))
      expect(workflow.on.workflow_dispatch.inputs.task_id).toMatchObject({ default: '', type: 'string' })
      const run = workflowStep(AGENT_RUN, 'run', 'Run Claude Code').run as string
      expect(run).toContain('TASK_FLAGS=(--task "${PINNED_TASK}")')
      expect(run).toContain('"${TASK_FLAGS[@]}" --command')
      // The server's ready claim matches only a Ready task, so an Inbox task is moved to Ready
      // immediately before the claim; a woken worker needs minutes to start, the claim milliseconds.
      expect(run).toMatch(/set-task-status\.ts "\$\{PINNED_TASK\}" Ready[\s\S]*astrid-agent run/)
      expect(workflowStep(AGENT_RUN, 'run', 'Run Claude Code').env?.PINNED_TASK).toContain('inputs.use_runner')
      const preflight = workflowStep(AGENT_RUN, 'run', 'Queue and inbox preflight')
      expect(preflight.env?.PINNED_TASK).toContain('inputs.use_runner')
      expect(preflight.run).toContain('const work=pinned ? slot===2 :')
    })

    it('ADEV-26: another slot claims the next free task before the costly steps and hands it to the session', () => {
      const r = take('2', 'CLAIMED 3f2a-77 ADEV-9 — Fix it\n', '0')
      expect(r.status, r.stderr).toBe(0)
      expect(r.called).toContain('scripts/claim-next-fixall-task.ts --agent claude --list board --preflight .agent-output/preflight.json')
      expect(r.out).toBe('go=true\n')
      expect(r.exported).toBe('ASTRID_CLAIMED_TASK=3f2a-77\n')
      expect(read('.github/agent-run-prompt.md')).toContain('$ASTRID_CLAIMED_TASK')
    })

    it('ADEV-26: every Ready task taken (exit 3) ends the worker quietly, without a session', () => {
      const r = take('2', 'NO_READY_TASK: nothing left\n', '3')
      expect(r.status).toBe(0)
      expect(r.out).toBe('go=false\n')
      expect(r.exported).toBe('')
    })

    it('ADEV-26: a claim error fails the worker, and a malformed id never reaches GITHUB_ENV', () => {
      expect(take('2', '', '1').status).toBe(1)
      const forged = take('2', 'CLAIMED $(touch${IFS}pwned)\n', '0')
      expect(forged.status).toBe(1)
      expect(forged.exported).toBe('')
    })
  })
})

describe('ADEV-378: the ship job keeps landing in-run instead of dispatching a fresh run', () => {
  const LAND = 'Land eligible handoffs and reconcile production'

  function fakeBin(dir: string, outputsPerPass: string[]): void {
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    // npx: write this pass's flags to $GITHUB_OUTPUT (the per-pass file), count the passes.
    writeFileSync(
      join(bin, 'npx'),
      `#!/usr/bin/env bash
n=$(cat "${dir}/count" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "${dir}/count"
outs=(${outputsPerPass.map(o => `"${o}"`).join(' ')})
printf '%b' "\${outs[$((n-1))]:-}" >> "$GITHUB_OUTPUT"
echo "pass $n ran"
`,
      { mode: 0o755 },
    )
    writeFileSync(join(bin, 'git'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 })
  }

  function run(outputsPerPass: string[]) {
    const dir = mkdtempSync(join(tmpdir(), 'ship-loop-'))
    fakeBin(dir, outputsPerPass)
    const output = join(dir, 'github-output')
    writeFileSync(output, '')
    const result = runWorkflowStep(workflowStep('.github/workflows/agent-ship.yml', 'ship', LAND), {
      cwd: dir,
      env: {
        PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
        GITHUB_OUTPUT: output,
        RUNNER_TEMP: dir,
        DRY_RUN: 'false',
        ASTRID_WEB_LIST_ID: 'list',
      },
    })
    return { ...result, passes: Number(readFileSync(join(dir, 'count'), 'utf8')), output: readFileSync(output, 'utf8') }
  }

  it('runs another pass at once while more PRs are landable, then stops', () => {
    const r = run(['more=true\\n', ''])
    expect(r.passes).toBe(2)
    // Nothing left: the chain step (a fresh run) is not asked for.
    expect(r.output).toBe('')
  })

  it('stops after one pass when nothing is landable or waiting', () => {
    const r = run([''])
    expect(r.passes).toBe(1)
    expect(r.output).toBe('')
  })
})
