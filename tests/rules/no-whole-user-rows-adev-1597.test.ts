/**
 * RULE (ADEV-1597): a query never loads a related user with `true`.
 *
 * `include: { owner: true }` returns the whole `User` row: `emailVerificationToken`,
 * `pendingEmail`, `mcpSettings`, `webhookUrl`. Whether that row then reaches a response is
 * decided somewhere else, by a spread nobody reads twice, and it did on five surfaces. So use
 * `safeUserSelect`, `taskUserSelect` or `publicUserSelect` (lib/user-select.ts).
 *
 * Every entry below was traced: the row stays on the server. A new entry needs the same reason,
 * and the counts are exact, so the list only shrinks.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const SCANNED = ['app', 'lib', 'mcp', 'services']

const OWN_SESSION = "the caller's own row, read to authenticate them; the answer is built field by field"
const AGENT_TOKEN = "the agent behind the presented token, read to authenticate it"
const PERMISSION_READ = 'read to decide access; the answer is built field by field'
const WORKFLOW_READ = 'read by the coding workflow on the server; the answer is built field by field'

const ALLOWED: Record<string, { count: number; why: string }> = {
  // ── Authentication ─────────────────────────────────────────────────────
  'lib/auth/session-cookie.ts': { count: 1, why: OWN_SESSION },
  'lib/webauthn.ts': { count: 1, why: OWN_SESSION },
  'app/api/sse/route.ts': { count: 1, why: OWN_SESSION },
  'app/api/v1/auth/mobile-session/route.ts': { count: 1, why: OWN_SESSION },
  'app/api/secure-files/[fileId]/confirm-upload/route.ts': { count: 1, why: OWN_SESSION },
  'app/api/secure-files/[fileId]/upload-url/route.ts': { count: 1, why: OWN_SESSION },
  'app/api/coding-agent/workflow-complete/route.ts': { count: 3, why: `${AGENT_TOKEN}; the task's people are only logged` },
  'app/api/webhooks/ai-agents/route.ts': { count: 1, why: AGENT_TOKEN },

  // ── Permission checks ──────────────────────────────────────────────────
  'app/api/secure-files/[fileId]/route.ts': { count: 7, why: PERMISSION_READ },
  'app/api/lists/[id]/invites/route.ts': { count: 1, why: PERMISSION_READ },
  'app/api/mcp/operations/handlers/comment-operations.ts': { count: 2, why: PERMISSION_READ },
  'app/api/mcp/operations/handlers/member-operations.ts': { count: 1, why: PERMISSION_READ },
  'app/api/mcp/operations/handlers/shared.ts': { count: 1, why: 'only the member ids are returned' },

  // ── Coding workflow and agent dispatch ─────────────────────────────────
  'app/api/coding-agent/github-trigger/route.ts': { count: 3, why: WORKFLOW_READ },
  'app/api/coding-workflow/approve-plan/route.ts': { count: 1, why: WORKFLOW_READ },
  'app/api/coding-workflow/merge-request/route.ts': { count: 1, why: WORKFLOW_READ },
  'app/api/coding-workflow/request-changes/route.ts': { count: 1, why: WORKFLOW_READ },
  'app/api/coding-workflow/status/[taskId]/route.ts': { count: 4, why: WORKFLOW_READ },
  'app/api/github/webhooks/route.ts': { count: 5, why: WORKFLOW_READ },
  'app/api/remote-servers/callback/route.ts': { count: 2, why: "needs the creator's webhook secret to verify the signature" },
  'lib/ai-agent-comment-service.ts': { count: 4, why: 'finds which agent to post as; the comment is read separately' },
  'lib/ai-agent-webhook-service.ts': { count: 2, why: 'reads whether the assignee is an agent' },
  'lib/ai-orchestrator.ts': { count: 1, why: WORKFLOW_READ },
  'lib/assistant-workflow/run-assistant-workflow.ts': { count: 1, why: WORKFLOW_READ },
  'lib/coding-workflow/start-tools-workflow.ts': { count: 1, why: WORKFLOW_READ },
  'lib/comment-approval-detector.ts': { count: 15, why: WORKFLOW_READ },
  'lib/webhooks/comment-notifier.ts': { count: 1, why: "needs the agent's webhookUrl and aiAgentConfig to deliver" },
  'lib/webhooks/task-assignment-notifier.ts': { count: 1, why: 'reads the agent to deliver to; the payload is built field by field' },
}

/** Relations to `User` in the schema, minus names that are a plain column on another model. */
function userRelationNames(): string[] {
  const schema = readFileSync(join(ROOT, 'prisma/schema.prisma'), 'utf8')
  const fields = [...schema.matchAll(/^ {2}(\w+)\s+(\w+)(\[\])?\??/gm)]
  const scalars = new Set(fields.filter(([, , type]) => /^(String|Int|Boolean|DateTime|Json)$/.test(type)).map(([, name]) => name))
  return [...new Set(fields.filter(([, name, type]) => type === 'User' && !scalars.has(name)).map(([, name]) => name))]
}

const RELATIONS = userRelationNames()
/** `owner: true`, or `owner: { include: …` which loads every column beside the include. */
const wholeRows = (source: string) =>
  source.match(new RegExp(`\\b(?:${RELATIONS.join('|')}):\\s*(?:true\\b|\\{\\s*include\\b)`, 'g'))?.length ?? 0

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) return []
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    return /\.(ts|tsx|js|mjs)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : []
  })
}

const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const found = Object.fromEntries(
  SCANNED.flatMap(dir => sourceFiles(join(ROOT, dir)))
    .map(file => [relative(ROOT, file), wholeRows(stripComments(readFileSync(file, 'utf8')))] as const)
    .filter(([, count]) => count > 0),
)

describe('ADEV-1597: related users are selected, never loaded whole', () => {
  it('recognises a whole row when one is planted', () => {
    expect(RELATIONS).toEqual(expect.arrayContaining(['user', 'owner', 'creator', 'assignee', 'author', 'sender']))
    expect(wholeRows('listMembers: { include: { user: true } }')).toBe(1)
    expect(wholeRows('creator: {\n  include: { webhookConfig: true } }')).toBe(1)
    expect(wholeRows('owner: { select: safeUserSelect }, ownerId: true')).toBe(0)
  })

  it('has no unlisted whole-user include, and no slack in the list', () => {
    const allowed = Object.fromEntries(Object.entries(ALLOWED).map(([file, { count }]) => [file, count]))
    expect(
      found,
      'Select the user with safeUserSelect, taskUserSelect or publicUserSelect (lib/user-select.ts). ' +
        'If the whole row is needed on the server and never leaves it, list the file with the reason; ' +
        'if a file now has fewer, lower its count.',
    ).toEqual(allowed)
  })
})
