/**
 * ADEV-1403: our own loops accept a task held by a personal Claude, not only the shared one.
 *
 * With Jon's key a loop running as `claude` claims, and signs as, Jon's own Claude when a task is
 * that agent's (ADEV-1378). Every script here compared the assignee with the shared address, so the
 * same loop then held its PR, thought its claim was lost, never released it, and let its lease lapse.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentEmail, customAgentEmail } from '@/lib/brand/agent-emails'
import { claimVerdict } from '@/scripts/lib/claim-still-held'
import { cloudHandoffEligible } from '@/scripts/lib/cloud-handoff'
import { CORE_REPO, coreHandoffEligible, coreHandoffHoldReason, orphanedHandoffAuthor, type CorePullRequest } from '@/scripts/lib/core-handoff'
import { isReleasableClaim, releaseDoingClaim, RELEASE_MARKER } from '@/scripts/lib/doing-release'
import { claimsToRenew } from '@/scripts/lib/held-claims'
import { harnessMailbox, isHarnessAgent, readOwnAgents, signerFor, type OwnAgent } from '@/scripts/lib/own-agents'

const sha = 'a'.repeat(40)
const CLAUDE = agentEmail('claude')
const jonsClaude: OwnAgent = { id: 'jons-claude', email: customAgentEmail('k3x9'), kind: 'claude', ownerId: 'jon' }
const jonsCodex: OwnAgent = { id: 'jons-codex', email: customAgentEmail('p7q2'), kind: 'codex', ownerId: 'jon' }
const jonsScript: OwnAgent = { id: 'jons-script', email: customAgentEmail('mybot'), kind: 'custom', ownerId: 'jon' }
const cathysClaude: OwnAgent = { id: 'cathys-claude', email: customAgentEmail('c4t8'), kind: 'claude', ownerId: 'cathy' }
const own = [jonsClaude, jonsCodex, jonsScript]

const heldBy = (agent: { id: string; email: string }) => ({
  identifier: 'ADEV-1403', completed: false, statusRole: 'doing',
  assignee: { id: agent.id, email: agent.email }, lists: [{ id: 'web', ownerId: 'jon' }],
})
const at = '2026-12-28T10:00:00Z'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-28T10:10:00Z'))
})
afterEach(() => vi.useRealTimers())

describe('ADEV-1403 the ship bot (cloudHandoffEligible)', () => {
  const eligible = (agent: { id: string; email: string }, over: Partial<Parameters<typeof cloudHandoffEligible>[0]> = {}) =>
    cloudHandoffEligible({
      branch: 'agent/claude-code/ADEV-1403-loops', headSha: sha, listId: 'web', ownAgents: own, task: heldBy(agent),
      comments: [{ authorId: agent.id, content: `Done\nAWAITING-DEPLOY: ${sha}`, createdAt: at }], ...over,
    })

  it("lands the board owner's own Claude, and still the shared one", () => {
    expect(eligible(jonsClaude)).toBe(true)
    expect(eligible({ id: 'claude-id', email: CLAUDE })).toBe(true)
  })

  it("refuses somebody else's personal Claude, whichever key the ship bot holds", () => {
    expect(eligible(cathysClaude)).toBe(false)
    expect(eligible(cathysClaude, { ownAgents: [cathysClaude] })).toBe(false)
  })

  it('judges the owner of the board it lands from, not of another list the task is on', () => {
    const task = { ...heldBy(cathysClaude), lists: [{ id: 'web', ownerId: 'jon' }, { id: 'hers', ownerId: 'cathy' }] }
    expect(eligible(cathysClaude, { ownAgents: [cathysClaude], task })).toBe(false)
  })

  it('refuses a board whose owner is unknown', () => {
    expect(eligible(jonsClaude, { task: { ...heldBy(jonsClaude), lists: [{ id: 'web' }] } })).toBe(false)
  })

  it("refuses an agent of another kind than the branch's", () => {
    expect(eligible(jonsCodex)).toBe(false)
    expect(eligible(jonsScript)).toBe(false)
    expect(eligible(jonsCodex, { branch: 'agent/codex/ADEV-1403-loops' })).toBe(true)
  })

  it("keeps the rule that the marker's author is the assignee", () => {
    const marker = (authorId: string) => [{ authorId, content: `AWAITING-DEPLOY: ${sha}`, createdAt: at }]
    expect(eligible(jonsClaude, { comments: marker('claude-id') })).toBe(false)
    expect(eligible({ id: 'claude-id', email: CLAUDE }, { comments: marker(jonsClaude.id) })).toBe(false)
  })

  it('holds the PR when the personal agents could not be read', () => {
    expect(eligible(jonsClaude, { ownAgents: [] })).toBe(false)
  })
})

describe('ADEV-1403 core PRs (coreHandoffEligible)', () => {
  const pr: CorePullRequest = {
    number: 41, headRefName: 'agent/claude-code/ADEV-1403-rule', headRefOid: sha, baseRefName: 'main',
  } as CorePullRequest
  const input = (agent: OwnAgent, ownAgents: OwnAgent[] = own) => ({
    repo: CORE_REPO, pr, listId: ['android', 'web'], task: heldBy(agent), ownAgents,
    comments: [{ authorId: agent.id, content: `AWAITING-MERGE: ${CORE_REPO}#41 ${sha}`, createdAt: at }],
  })

  it("accepts the board owner's own Claude, and gives no hold reason", () => {
    expect(coreHandoffEligible(input(jonsClaude))).toBe(true)
    expect(coreHandoffHoldReason(input(jonsClaude))).toBeNull()
  })

  it("refuses somebody else's, and says whose task it is", () => {
    expect(coreHandoffEligible(input(cathysClaude))).toBe(false)
    expect(coreHandoffEligible(input(cathysClaude, [cathysClaude]))).toBe(false)
    expect(coreHandoffHoldReason(input(cathysClaude))).toContain(cathysClaude.email)
  })

  it('gives a handoff that lost its assignee back to the personal agent that wrote it', () => {
    const { task, comments } = input(jonsClaude)
    const orphan = { ...task, assignee: null }
    const shared = { id: 'claude-id', email: CLAUDE }
    expect(orphanedHandoffAuthor({ task: orphan, comments, candidates: [shared, jonsClaude] })).toEqual(jonsClaude)
    expect(orphanedHandoffAuthor({ task: orphan, comments, candidates: [shared] })).toBeNull()
  })
})

describe('ADEV-1403 the claim check (claimVerdict)', () => {
  const doing = (email: string) => ({ statusRole: 'doing', assignee: { email } })

  it('still holds a task held by our own Claude', () => {
    expect(claimVerdict(doing(jonsClaude.email), CLAUDE, own)).toEqual({ held: true })
  })

  it("is lost to somebody else's Claude, and to our own Codex", () => {
    expect(claimVerdict(doing(cathysClaude.email), CLAUDE, own).held).toBe(false)
    expect(claimVerdict(doing(jonsCodex.email), CLAUDE, own).held).toBe(false)
  })
})

describe('ADEV-1403 releasing a dead run (doing-release)', () => {
  const doing = (agent: OwnAgent) => ({ id: 't1', statusRole: 'doing', creatorId: 'jon', assignee: { email: agent.email } })

  it("releases our own Claude's task, never somebody else's", () => {
    expect(isReleasableClaim(doing(jonsClaude), CLAUDE, own)).toBe(true)
    expect(isReleasableClaim(doing(jonsCodex), CLAUDE, own)).toBe(false)
    expect(isReleasableClaim(doing(cathysClaude), CLAUDE, own)).toBe(false)
  })

  it('names the harness on the second release, so the reply reaches the loop', async () => {
    const comment = vi.fn(async (_task: { id: string }, _content: string) => {})
    await releaseDoingClaim({
      task: doing(jonsClaude), comments: [{ content: `${RELEASE_MARKER}. x`, createdAt: at }], branches: [], why: 'x',
      ownAgents: own, api: { setStatus: vi.fn(async () => {}), handBack: vi.fn(async () => {}), comment },
    })
    expect(comment.mock.calls[0][1]).toMatch(/\nAGENT-HANDBACK: claude$/)
  })
})

describe('ADEV-1403 the claim heartbeat (claimsToRenew)', () => {
  it("renews our own Claude's lease, and nobody else's", () => {
    const lease = { statusRole: 'doing', claimHeartbeatAt: '2026-12-28T10:05:00Z', claimLeaseExpiresAt: '2026-12-28T10:20:00Z' }
    const tasks = ['claude-id', jonsClaude.id, cathysClaude.id].map(id => ({ id: `held-by-${id}`, claimHolderId: id, ...lease }))
    expect(claimsToRenew(tasks, {
      agentId: 'claude-id', ownAgentIds: [jonsClaude.id], runStartedAt: new Date(at), now: new Date('2026-12-28T10:10:00Z'),
    })).toEqual(['held-by-claude-id', `held-by-${jonsClaude.id}`])
  })
})

describe('ADEV-1403 own-agents', () => {
  it('a personal Claude goes by claude, not openclaw', () => {
    expect(harnessMailbox(jonsClaude.email, own)).toBe('claude')
    expect(harnessMailbox(jonsScript.email, own)).toBe('openclaw')
    expect(harnessMailbox(CLAUDE, own)).toBe('claude')
    expect(harnessMailbox('jon@example.test', own)).toBeNull()
    expect(isHarnessAgent(jonsClaude.email.toUpperCase(), CLAUDE, own)).toBe(true)
  })

  it('signs as the personal agent, without looking the shared one up', async () => {
    const fetchImpl = vi.fn()
    expect(await signerFor(jonsClaude.email, own, { fetchImpl })).toEqual({ authorId: jonsClaude.id })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(await signerFor('jon@example.test', own, { fetchImpl })).toBeNull()
  })

  it("reads the key's own agents, and counts none it cannot read in full", async () => {
    const answer = (status: number, body: unknown) =>
      vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch
    const warn = vi.fn()
    const read = (fetchImpl: typeof fetch) => readOwnAgents({ accessToken: 't', apiBase: 'https://x.test', fetchImpl, warn })
    expect(await read(answer(200, { agents: [{ ...jonsClaude, name: 'x' }, { id: 'old', email: 'old@x.test' }] }))).toEqual([jonsClaude])
    expect(await read(answer(404, {}))).toEqual([])
    expect(warn).not.toHaveBeenCalled()
    expect(await read(answer(500, {}))).toEqual([])
    expect(warn).toHaveBeenCalledOnce()
  })
})

describe('ADEV-1403 the scripts pass what they read', () => {
  const source = (name: string) => readFileSync(join(process.cwd(), 'scripts', name), 'utf8')

  it.each(['land-and-deploy.ts', 'open-fixall-prs.ts', 'check-claim.ts', 'release-stuck-doing.ts', 'heartbeat-held-claims.ts'])(
    '%s reads the personal agents', name => {
      expect(source(name).includes('readOwnAgents(')).toBe(true)
    })

  it('the ship bot names no agent from its address alone', () => {
    expect(source('land-and-deploy.ts').includes('agentMailboxFromEmail(')).toBe(false)
  })
})
