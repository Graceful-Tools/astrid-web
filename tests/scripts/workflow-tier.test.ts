/**
 * ADEV-552 — the workflow lander (Jon, 2026-12-05): "no GitHub visits", without Jon in the loop for every
 * workflow file. A `.github/` change that touches no security declaration lands like code; one
 * that does waits for the owner's tap in Astrid, and the ship bot's lander token merges it.
 */
import { describe, it, expect } from 'vitest'
import { workflowFileRisk, workflowTierHolds, WORKFLOW_GUARD_PATHS } from '@/scripts/lib/workflow-tier'
import { landablePullRequests, protectedPathHold, needsWorkflowPatches, RUNNER_PR_MARKER, type PullRequestSummary } from '@/scripts/lib/land-and-deploy'
import { mergeCardReturn, mergeApprovalRequestComment, type CloudHandoffComment } from '@/scripts/lib/cloud-handoff'

const wf = '.github/workflows/agent-run.yml'
const patch = (...lines: string[]) => ['@@ -1,3 +1,3 @@', ' jobs:', ...lines].join('\n')
const risk = (p: string, path = wf, status = 'modified') => workflowFileRisk({ path, status, patch: p })

describe('workflowFileRisk: changed lines, not paths', () => {
  it('lets ordinary YAML through: step order, flags, timeouts, script arguments', () => {
    expect(risk(patch('-    timeout-minutes: 30', '+    timeout-minutes: 45'))).toBeNull()
    expect(risk(patch('-        run: npm test', '+        run: npm test -- --shard=2'))).toBeNull()
    expect(risk(patch('+      # a comment', '+      - name: Print the summary', '+        run: cat .agent-output/summary.md'))).toBeNull()
  })

  it.each([
    ['permissions block', '+permissions:'],
    ['a scope inside one', '+      contents: write'],
    ['a scope removed', '-      id-token: write'],
    ['an app token permission', '+          permission-workflows: write'],
    ['a secret read', '+          TOKEN: ${{ secrets.VERCEL_TOKEN }}'],
    ['inherited secrets', '+    secrets: inherit'],
    ['an environment', '+    environment: production'],
    ['a trigger', '+  pull_request_target:'],
    ['a workflow_run trigger', '+  workflow_run:'],
    ['the runner', '+    runs-on: self-hosted'],
    ['the job token', '+          GH_TOKEN: ${{ github.token }}'],
    ['checkout credentials', '+          persist-credentials: true'],
    ['an event-named ref', '+          ref: ${{ github.event.pull_request.head.sha }}'],
    ['the app a token is minted from', '+          app-id: ${{ vars.OTHER }}'],
  ])('holds %s', (_label, line) => {
    expect(risk(patch(line))).not.toBeNull()
  })

  it('holds a new third-party action, a tag ref, or an unpinned trusted one', () => {
    expect(risk(patch('+      - uses: someone/action@v1'))).toMatch(/action/)
    expect(risk(patch('+      - uses: someone/action@' + 'a'.repeat(40)))).toMatch(/action/)
    expect(risk(patch('+      - uses: actions/checkout@v7'))).toMatch(/action/)
  })

  it('lets a commit-pinned actions/* or github/* reference, or a local action, change', () => {
    expect(risk(patch('-      - uses: actions/checkout@' + 'a'.repeat(40) + ' # v7.0.0',
      '+      - uses: actions/checkout@' + 'b'.repeat(40) + ' # v7.0.1'))).toBeNull()
    expect(risk(patch('+      - uses: github/codeql-action/init@' + 'c'.repeat(40)))).toBeNull()
    expect(risk(patch('+        uses: ./.github/actions/agent-setup'))).toBeNull()
    expect(risk(patch('-      - uses: someone/action@v1'))).toBeNull() // removing one narrows what runs
  })

  it('fails closed: no patch, a rename, a guard file', () => {
    expect(workflowFileRisk({ path: wf, status: 'modified', patch: null })).toMatch(/not returned/)
    expect(risk(patch('+    timeout-minutes: 5'), wf, 'renamed')).toMatch(/renamed/)
    for (const guard of WORKFLOW_GUARD_PATHS) expect(risk(patch('+ # comment'), guard)).toMatch(/guard/)
  })

  it('a new workflow file carries its triggers, so it is a person\'s call', () => {
    expect(risk(patch('+name: New', '+on:', '+  push:'), '.github/workflows/new.yml', 'added')).not.toBeNull()
  })

  it('treats non-executable .github files (docs, Dependabot config) as ordinary', () => {
    expect(risk(patch('+  - package-ecosystem: npm'), '.github/dependabot.yml')).toBeNull()
    expect(risk(patch('+Be kind.'), '.github/copilot-instructions.md')).toBeNull()
  })
})

describe('workflowTierHolds', () => {
  it('a listed path with no patch entry fails closed', () => {
    expect(workflowTierHolds([{ path: wf }], [])).toEqual([`${wf} its diff was not returned, so nobody has read it`])
  })
  it('ignores paths outside .github and the guards', () => {
    expect(workflowTierHolds([{ path: 'app/page.tsx' }], [])).toEqual([])
  })
})

describe('protectedPathHold with patches', () => {
  const files = [{ path: wf }, { path: 'scripts/x.ts' }]
  it('no hold for an auto-tier change; a person for a declaration change', () => {
    expect(protectedPathHold(files, [{ path: wf, patch: patch('+    timeout-minutes: 5') }])).toBeNull()
    expect(protectedPathHold(files, [{ path: wf, patch: patch('+permissions: write-all') }])).toMatch(/person approves this one in Astrid/)
  })
  it('without patches, every .github change and every guard file waits, as before', () => {
    expect(protectedPathHold(files)).toMatch(/human reviews workflow changes/)
    expect(protectedPathHold([{ path: 'scripts/lib/workflow-tier.ts' }])).toMatch(/human reviews/)
  })
  it('needsWorkflowPatches reads patches only when they decide something', () => {
    expect(needsWorkflowPatches([{ path: 'app/x.ts' }])).toBe(false)
    expect(needsWorkflowPatches([{ path: wf }])).toBe(true)
    expect(needsWorkflowPatches([{ path: 'scripts/lib/workflow-tier.ts' }])).toBe(true)
  })
})

describe('the ship bot with the lander token', () => {
  const head = 'd'.repeat(40)
  const reviewed = [{ name: 'Typecheck, Lint & Unit Tests', bucket: 'pass' },
    { name: 'agent-security-review', bucket: 'pass', workflow: 'Agent Security Review' }]
  const pr = (over: Partial<PullRequestSummary> = {}): PullRequestSummary => ({
    number: 1200, headRefName: 'agent/claude-code/ADEV-600', baseRefName: 'main', headRefOid: head, body: RUNNER_PR_MARKER,
    cloudHandoffValid: true, isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
    files: [{ path: wf }], patches: [{ path: wf, patch: patch('+    timeout-minutes: 5') }],
    checks: reviewed as PullRequestSummary['checks'], ...over,
  })

  it('lands an auto-tier workflow change with no tap, once the security review passed', () => {
    expect(landablePullRequests([pr()], { canMergeWorkflows: true }).land).toHaveLength(1)
    const unreviewed = pr({ checks: [{ name: 'Typecheck, Lint & Unit Tests', bucket: 'pass' }] as PullRequestSummary['checks'] })
    expect(landablePullRequests([unreviewed], { canMergeWorkflows: true }).land).toHaveLength(0)
  })

  it('without the lander token, an auto-tier change still cannot land', () => {
    const decision = landablePullRequests([pr()])
    expect(decision.land).toHaveLength(0)
    expect(decision.skipped[0]?.why).toMatch(/cannot merge workflow files/)
  })

  it('ADEV-677: a run without the lander token says so, instead of sending the PR to a person', () => {
    const why = landablePullRequests([pr()]).skipped[0]?.why ?? ''
    expect(why).toMatch(/ASTRID_LANDER_GH_TOKEN/)
    expect(why).not.toMatch(/a person merges/)
    // Copilot on #1280: an Android/iOS/Windows workflow PR is held because the token never covers
    // that repo, so the reason must say which repos it covers rather than imply a ship run clears it.
    expect(why).toMatch(/astrid-web and astrid-core only/)
  })

  it('holds a declaration change until the owner taps, then lands it', () => {
    const scoped = pr({ patches: [{ path: wf, patch: patch('+      contents: write') }] })
    expect(landablePullRequests([scoped], { canMergeWorkflows: true }).land).toHaveLength(0)
    expect(landablePullRequests([{ ...scoped, personApproved: true }], { canMergeWorkflows: true }).land).toHaveLength(1)
  })

  it('an approved workflow PR goes back to its agent only when the lander can merge it (ADEV-546)', () => {
    const jon = 'jon-1'
    const agent = 'ai-agent-claude'
    const task = { identifier: 'ADEV-600', statusRole: 'ready', completed: false,
      assignee: { id: jon }, lists: [{ id: 'web', ownerId: jon }] }
    const comments: CloudHandoffComment[] = [
      { authorId: agent, createdAt: '2026-12-05T01:00:00Z', author: { isAIAgent: true },
        content: mergeApprovalRequestComment({ prNumber: 1200, headSha: head, why: 'Adds a permission.' }) },
      { authorId: jon, createdAt: '2026-12-05T01:05:00Z', author: { isAIAgent: false }, content: '1 — Land it' },
    ]
    const input = { prNumber: 1200, headSha: head, task, comments, files: [{ path: wf }] }
    expect(mergeCardReturn(input)).toBeNull()
    expect(mergeCardReturn({ ...input, canMergeWorkflows: true })).toBe(agent)
  })
})
