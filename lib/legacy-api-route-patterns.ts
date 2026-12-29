/**
 * The legacy `/api/*` routes that exist on disk (ADEV-660).
 *
 * The census asks "is this legacy route safe to delete?", which is only a
 * question about routes that exist. Beaconing every `/api/*` path turned it into
 * a log of vulnerability scanners: a second serverless invocation, a row per
 * probe per day, and a `beaconedKeys` entry that never shrinks. The middleware
 * beacons only paths that match one of these.
 *
 * Prisma-free so the edge bundle can import it. Kept in sync with every
 * `route.ts` under `app/api` (minus `/api/v1`) by
 * tests/rules/legacy-api-route-patterns-match-disk.test.ts. `[x]` is one segment
 * and `[...x]` is one or more.
 */
export const LEGACY_API_ROUTE_PATTERNS: readonly string[] = [
  '/api/admin/analytics',
  '/api/admin/analytics/admins',
  '/api/admin/analytics/admins/[id]',
  '/api/admin/encryption-census',
  '/api/admin/encryption-rotation',
  '/api/admin/feature-requests',
  '/api/admin/features',
  '/api/admin/live-connections',
  '/api/admin/waiting-report',
  '/api/ai-agent/webhook',
  '/api/auth/[...nextauth]',
  '/api/auth/desktop/grant',
  '/api/auth/webauthn/authenticate/options',
  '/api/auth/webauthn/authenticate/verify',
  '/api/auth/webauthn/passkeys',
  '/api/auth/webauthn/register/options',
  '/api/auth/webauthn/register/verify',
  '/api/calendar/tasks.ics',
  '/api/coding-agent/github-trigger',
  '/api/coding-agent/info',
  '/api/coding-agent/workflow-complete',
  '/api/coding-workflow/approve-plan',
  '/api/coding-workflow/create',
  '/api/coding-workflow/merge-request',
  '/api/coding-workflow/progress/[taskId]',
  '/api/coding-workflow/request-changes',
  '/api/coding-workflow/start-ai-orchestration',
  '/api/coding-workflow/start-tools-workflow',
  '/api/coding-workflow/status/[taskId]',
  '/api/contacts/google/authorize',
  '/api/contacts/google/callback',
  '/api/cron/abandoned-uploads',
  '/api/cron/analytics',
  '/api/cron/binding-audit',
  '/api/cron/github-projects-sync',
  '/api/cron/github-sync',
  '/api/cron/goal-signals-poll',
  '/api/cron/jobs',
  '/api/cron/reminders',
  '/api/cron/results-settle',
  '/api/cron/system-tasks',
  '/api/cron/waiting-settle',
  '/api/debug/test-notifications',
  '/api/downloads/[filename]',
  '/api/events/poll',
  '/api/github/disconnect',
  '/api/github/install-url',
  '/api/github/manual-setup',
  '/api/github/repositories/refresh',
  '/api/github/setup',
  '/api/github/webhooks',
  '/api/health',
  '/api/images/store',
  '/api/internal/legacy-api-usage',
  '/api/internal/uitest-runs',
  '/api/internal/user-model-preferences',
  '/api/internal/web-vitals',
  '/api/invitations',
  '/api/invitations/[token]',
  '/api/lists',
  '/api/lists/[id]/invites',
  '/api/lists/[id]/manual-order',
  '/api/lists/[id]/members',
  '/api/lists/[id]/preview',
  '/api/lists/[id]/tasks',
  '/api/lists/[id]/transfer-ownership',
  '/api/lists/[id]/upload-image',
  '/api/lists/public',
  '/api/lists/restore-defaults',
  '/api/lists/upload-image',
  '/api/mcp/context',
  '/api/mcp/operations',
  '/api/mcp/sync',
  '/api/mcp/user-tokens',
  '/api/push/subscribe',
  '/api/reminders/status',
  '/api/remote-servers/callback',
  '/api/secure-files/[fileId]',
  '/api/secure-files/[fileId]/confirm-upload',
  '/api/secure-files/[fileId]/upload-url',
  '/api/secure-upload/upload-complete',
  '/api/settings/reminders/unsubscribe',
  '/api/sse',
  '/api/sse/health',
  '/api/sse/status',
  '/api/statuses',
  '/api/tasks',
  '/api/tasks/[id]/share-to-claude',
  '/api/users/[userId]/is-coding-agent',
  '/api/webhooks/ai-agents',
  '/api/webhooks/claude-integration',
  '/api/webhooks/email',
  '/api/webhooks/gemini-integration',
  '/api/webhooks/github-issues',
  '/api/webhooks/openai-integration',
]

function compile(pattern: string): RegExp {
  const body = pattern
    .split('/')
    .map(segment => {
      if (segment.startsWith('[...')) return '.+'
      if (segment.startsWith('[')) return '[^/]+'
      return segment.replace(/[.*+?^${}()|\\]/g, '\\$&')
    })
    .join('/')
  return new RegExp(`^${body}/?$`)
}

const COMPILED = LEGACY_API_ROUTE_PATTERNS.map(compile)

/** Does a route handler exist for this path? Probes for files that don't exist do not. */
export function isKnownLegacyApiRoute(pathname: string): boolean {
  return COMPILED.some(re => re.test(pathname))
}
