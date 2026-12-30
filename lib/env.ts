/**
 * The registry of every environment variable this app reads.
 *
 * There was no such registry: 150 variables were read across the codebase,
 * 88 appeared in .env.example, and neither list knew about the other. Two
 * consequences, both of which happened:
 *
 *   - Secrets that gate real behaviour (GITHUB_SYNC_CLIENT_SECRET,
 *     MAILGUN_WEBHOOK_SIGNING_KEY, CLOUDFLARE_EMAIL_WEBHOOK_SECRET …) were
 *     undocumented, so a deployment silently ran without them.
 *   - CRON_SECRET was absent from the validator for months while
 *     lib/cron-auth.ts failed closed on it, so all five cron routes 401'd —
 *     no reminders, digests, analytics, sync or cleanup — with nothing in any
 *     check saying so (task a5eb65a4).
 *
 * scripts/check-env-schema.ts diffs this registry against .env.example AND
 * against the actual `process.env` reads in source, in both directions, and
 * fails predeploy on any drift. scripts/validate-production-env.ts checks a
 * live environment against the same registry, so the two cannot disagree.
 *
 * ── A CONSTRAINT THAT LOOKS LIKE AN OVERSIGHT ────────────────────────────────
 * This module deliberately does NOT export typed accessors that the brand
 * modules read through. `process.env.NEXT_PUBLIC_*` must be referenced
 * LITERALLY for Next.js to inline it into the client bundle; behind an
 * accessor function every brand value is `undefined` in the browser. See the
 * note at the top of lib/brand/config.ts. The registry documents and validates
 * those variables without changing how they are read.
 */

import { androidAppLinksProblem } from './brand/android-asset-links'
import { brandIconSourceProblem } from './brand/icon-source'
import { isValidKeyShape } from './encryption-keys'
import { retentionDaysProblem } from './runtime-binding/audit-retention'

/**
 * How a variable is supplied, which decides whether it belongs in
 * .env.example at all.
 */
export type EnvScope =
  /** Must be set in production. Absence is an outage. */
  | 'required'
  /** Enables a feature. Absence degrades gracefully. */
  | 'optional'
  /** Injected by the host (Vercel, Node, CI). Never authored by an operator. */
  | 'platform'
  /** Read only by scripts, tests or local tooling. */
  | 'tooling'

export interface EnvVar {
  name: string
  scope: EnvScope
  /** One line: what breaks without it, or what it turns on. */
  description: string
  /** Optional shape check, used by validate-production-env. */
  validate?: (value: string) => string | null
  /**
   * Consumed by a third-party library rather than by this codebase, so the
   * drift scanner cannot see a read for it. Still operator-authored, so it
   * belongs in .env.example.
   */
  readExternally?: boolean
}

const isUrl = (v: string) =>
  /^https?:\/\//.test(v) ? null : 'Must be an absolute http(s) URL'
const isPostgres = (v: string) =>
  /^postgres(ql)?:\/\//.test(v) ? null : 'Must be a postgres:// connection string'
const isEmail = (v: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? null : 'Must be an email address'
const isUrlScheme = (v: string) =>
  /^[A-Za-z][A-Za-z0-9+.-]*$/.test(v) ? null : 'Must be a valid URL scheme without ://'
const isHexColour = (v: string) =>
  /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(v) ? null : 'Must be a hex colour, e.g. #a855f7'
const isDomain = (v: string) =>
  /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v) ? null : 'Must be a bare domain, no scheme'
const isEncryptionKey = (v: string) =>
  isValidKeyShape(v) ? null : 'Must be 64 hex characters (32 bytes): generate with `openssl rand -hex 32`'
const minLength = (n: number) => (v: string) =>
  v.length >= n ? null : `Must be at least ${n} characters`

export const ENV_VARS: EnvVar[] = [
  // ── Database ──────────────────────────────────────────────────────────────
  { name: 'DATABASE_URL', scope: 'required', description: 'Pooled Postgres connection used by every runtime query.', validate: isPostgres },
  { name: 'DATABASE_URL_DIRECT', scope: 'required', description: 'Unpooled Postgres connection; migrations run through it at deploy time.', validate: isPostgres },
  { name: 'SOCKET_API_TOKEN', scope: 'tooling', description: 'Socket (socket.dev) API token with packages:list, for the package gate (npm run deps:add / deps:check). Unset means every new package is refused.' },
  { name: 'SOCKET_ORG_SLUG', scope: 'tooling', description: 'The Socket organization the token belongs to, for the package gate.' },
  { name: 'DATABASE_URL_PROD', scope: 'tooling', description: 'Production pooled URL, for local deploy/backup scripts.' },
  { name: 'DATABASE_URL_DIRECT_PROD', scope: 'tooling', description: 'Production direct URL, for local migration scripts.' },
  { name: 'PRODUCTION_DATABASE_URL', scope: 'tooling', description: 'Legacy alias read by older maintenance scripts.' },
  { name: 'UITEST_MINT_SECRET', scope: 'optional', description: 'ADEV-390: the UI suites\' narrow login. Bearer secret for /api/internal/uitest-runs, which mints or deletes uitest+<runId> accounts and nothing else; a dev-only machine holds this instead of the production database URL. Unset leaves the route closed.' },
  { name: 'UITEST_MINT_URL', scope: 'tooling', description: 'Overrides the origin scripts/uitest-account.ts calls for the mint route (default https://www.<brand domain>).' },
  { name: 'UITEST_DATABASE_URL', scope: 'tooling', description: 'Overrides which database scripts/uitest-account.ts mints a UI-test session in; defaults to the production URL, since the app under UI test talks to production.' },
  { name: 'TEST_DATABASE_URL', scope: 'tooling', description: 'Disposable local Postgres the integration and browser tests write their fixtures to; never a real database.' },
  { name: 'AUTO_MIGRATE_ON_STARTUP', scope: 'optional', description: 'Set to "true" to run pending migrations at server start. Off by default: migrations belong to the deploy.' },
  { name: 'ALLOW_PRODUCTION_DESTRUCTIVE', scope: 'tooling', description: 'Safety interlock that destructive maintenance scripts require.' },
  { name: 'ALLOW_DESTRUCTIVE_MIGRATIONS', scope: 'tooling', description: 'Set to "true" to let a pending DROP/RENAME/SET NOT NULL migration apply; the deploy workflow refuses one otherwise, because it migrates BEFORE the code is live (AWTD-959).' },

  // ── Authentication ────────────────────────────────────────────────────────
  { name: 'NEXTAUTH_SECRET', scope: 'required', description: 'Signs session JWTs and WebAuthn state. Rotating it signs everyone out.', validate: minLength(32) },
  { name: 'NEXTAUTH_URL', scope: 'required', description: 'Canonical absolute origin. NextAuth callbacks and every absolute link in /llms.txt derive from it.', validate: isUrl },
  { name: 'NEXT_PUBLIC_BASE_URL', scope: 'optional', description: 'Client-visible base URL; falls back to the brand origin.', validate: isUrl },
  { name: 'NEXT_PUBLIC_API_URL', scope: 'optional', description: 'Overrides the API origin for a split-host deployment.', validate: isUrl },
  { name: 'NEXT_PUBLIC_APP_URL', scope: 'optional', description: 'Overrides the app origin used in client-side links.', validate: isUrl },
  { name: 'GOOGLE_CLIENT_ID', scope: 'optional', description: 'Google sign-in. Required when the authGoogle capability is on.' },
  { name: 'GOOGLE_CLIENT_SECRET', scope: 'optional', description: 'Google sign-in secret.' },
  { name: 'GOOGLE_ALLOWED_AUDIENCES', scope: 'optional', description: 'Extra Google client ids whose ID tokens are accepted (comma-separated).' },
  { name: 'APPLE_CLIENT_IDS', scope: 'optional', description: 'Apple client ids whose identity tokens are accepted (comma-separated); adds to the iOS bundle id.' },
  { name: 'INITIAL_ADMIN_EMAIL', scope: 'optional', description: 'Address granted admin on bootstrap. Unset means no bootstrap admin at all.', validate: isEmail },
  { name: 'REGISTRATION_ALLOWED_EMAIL_DOMAINS', scope: 'optional', description: 'Comma-separated domains and/or full addresses that may create an account (passkey sign-up and first federated sign-in). Existing accounts are unaffected; INITIAL_ADMIN_EMAIL is always admitted. Unset means registration is open (ADEV-104).' },
  { name: 'PROJECT_MODE_ALLOWLIST_EMAILS', scope: 'optional', description: 'Comma-separated emails that get the project_mode flag on top of admin grants (AWTD-1660). Verified accounts only; unset means nobody.' },
  { name: 'NEXT_PUBLIC_BRAND_WEBAUTHN_RP_ID', scope: 'optional', description: 'Overrides the WebAuthn RP ID. Changing it on a live deployment invalidates every registered passkey.' },

  // ── Email ─────────────────────────────────────────────────────────────────
  { name: 'EMAIL_TRANSPORT', scope: 'optional', description: 'Outbound email backend: resend (default), smtp (any relay, via nodemailer) or log (never send). An unknown value stops the boot (lib/email-transport.ts, AWTD-1466).' },
  { name: 'RESEND_API_KEY', scope: 'optional', description: 'Outbound email. Without it nothing is sent and sends are logged instead.' },
  { name: 'SMTP_URL', scope: 'optional', description: 'EMAIL_TRANSPORT=smtp: the relay, e.g. smtp://user:pass@smtp.example.com:587 or smtps://…:465. With smtp and neither this nor SMTP_HOST, the boot refuses.' },
  { name: 'SMTP_HOST', scope: 'optional', description: 'EMAIL_TRANSPORT=smtp: relay host, when SMTP_URL is not used.', validate: isDomain },
  { name: 'SMTP_PORT', scope: 'optional', description: 'EMAIL_TRANSPORT=smtp with SMTP_HOST: port. Default 587, or 465 with SMTP_SECURE=true.' },
  { name: 'SMTP_USER', scope: 'optional', description: 'EMAIL_TRANSPORT=smtp with SMTP_HOST: username. Unset sends without authenticating.' },
  { name: 'SMTP_PASS', scope: 'optional', description: 'EMAIL_TRANSPORT=smtp with SMTP_HOST: password.' },
  { name: 'SMTP_SECURE', scope: 'optional', description: 'EMAIL_TRANSPORT=smtp with SMTP_HOST: "true" for implicit TLS (port 465). Otherwise STARTTLS is used when the relay offers it.' },
  { name: 'FROM_EMAIL', scope: 'optional', description: 'From address for outbound mail. Defaults to noreply@<brand domain>.', validate: isEmail },
  { name: 'RESEND_WEBHOOK_SECRET', scope: 'optional', description: 'Svix signing secret (whsec_…) verifying inbound Resend email-to-task webhooks. Without it the route rejects everything.' },
  { name: 'MAILGUN_WEBHOOK_SIGNING_KEY', scope: 'optional', description: 'Verifies inbound Mailgun email-to-task webhooks. Without it the route rejects everything.' },
  { name: 'CLOUDFLARE_EMAIL_WEBHOOK_SECRET', scope: 'optional', description: 'Verifies inbound Cloudflare Email Routing webhooks.' },
  { name: 'FEATURE_REQUEST_EMAIL', scope: 'optional', description: 'Recipient for feature-access requests. Unset: the brand support address; a partner with no support address of its own sends none (AWTD-1640).', validate: isEmail },

  // ── Scheduled jobs ────────────────────────────────────────────────────────
  { name: 'CRON_SECRET', scope: 'required', description: 'REQUIRED: lib/cron-auth.ts fails closed, so all five cron routes 401 without it — no reminders, digests, analytics, sync or upload cleanup.' },
  { name: 'ALLOW_UNAUTHENTICATED_CRON', scope: 'tooling', description: 'Local-only escape hatch for hitting cron routes without a secret. Ignored when NODE_ENV=production, by design.' },

  // ── Storage, cache, push ──────────────────────────────────────────────────
  { name: 'BLOB_READ_WRITE_TOKEN', scope: 'optional', readExternally: true, description: 'Vercel Blob static token, read by the @vercel/blob SDK itself. Off Vercel only: local dev and a self-hosted vercel-blob driver, where there is no OIDC token. Production has none since 2026-10-31 and authenticates with VERCEL_OIDC_TOKEN + BLOB_STORE_ID, which the SDK prefers (AWTD-1368, AWTD-1413). Not used for client upload tokens or callback signatures (AWTD-1386).' },
  { name: 'BLOB_WEBHOOK_PUBLIC_KEY', scope: 'optional', description: 'Ed25519 key verifying presigned-upload callbacks. Required for direct uploads on Vercel Blob; without it they are refused (lib/secure-storage.ts presignedUploadsEnabled, AWTD-1368, AWTD-1386). Provisioned by the Blob store\'s OIDC upgrade.' },
  { name: 'STORAGE_DRIVER', scope: 'optional', description: 'Where uploads live: vercel-blob (default), s3 (any S3-compatible store), local (a mounted directory) or azure-blob (an Azure Blob Storage container, AWTD-1465). s3, local and azure-blob are served by the app itself at /api/v1/storage/* — the self-hosted path (lib/storage/object-store.ts, docs/deployment/SELF_HOSTING.md, AWTD-1286). An unknown value stops the boot.' },
  { name: 'STORAGE_LOCAL_DIR', scope: 'optional', description: 'STORAGE_DRIVER=local: the directory objects are written to. Default ./data/uploads. Must be a persistent volume.' },
  { name: 'S3_BUCKET', scope: 'optional', description: 'STORAGE_DRIVER=s3: the bucket. Kept private — the app serves objects itself, so no public policy or CORS rule is needed.' },
  { name: 'S3_REGION', scope: 'optional', description: 'STORAGE_DRIVER=s3: the bucket region. Default us-east-1 (what MinIO expects; R2 takes auto).' },
  { name: 'S3_ENDPOINT', scope: 'optional', description: 'STORAGE_DRIVER=s3: the store origin for anything that is not AWS (MinIO, R2, Ceph). Requests are then path-style.', validate: isUrl },
  { name: 'S3_ACCESS_KEY_ID', scope: 'optional', description: 'STORAGE_DRIVER=s3: access key. Required with the s3 driver; the boot refuses without it.' },
  { name: 'S3_SECRET_ACCESS_KEY', scope: 'optional', description: 'STORAGE_DRIVER=s3: secret key. Required with the s3 driver; the boot refuses without it.' },
  { name: 'AZURE_STORAGE_CONTAINER', scope: 'optional', description: 'STORAGE_DRIVER=azure-blob: the container. Kept private; create it before the first upload. Required with azure-blob; the boot refuses without it.' },
  { name: 'AZURE_STORAGE_CONNECTION_STRING', scope: 'optional', description: 'STORAGE_DRIVER=azure-blob: authenticate with the account key in this connection string (also how Azurite is reached). Without it, AZURE_STORAGE_ACCOUNT and Managed Identity are used.' },
  { name: 'AZURE_STORAGE_ACCOUNT', scope: 'optional', description: 'STORAGE_DRIVER=azure-blob without a connection string: the storage account, authenticated by DefaultAzureCredential (Managed Identity). The identity needs Storage Blob Data Contributor, and Storage Blob Delegator for signed reads.' },
  { name: 'AZURE_CLIENT_ID', scope: 'optional', readExternally: true, description: 'STORAGE_DRIVER=azure-blob with a USER-assigned managed identity: its client id, read by DefaultAzureCredential (@azure/identity) to pick that identity. deploy/azure sets it. Unneeded with a system-assigned identity or a connection string.' },
  { name: 'REMOTE_IMAGE_ALLOWED_HOSTS', scope: 'optional', description: 'Comma-separated HTTPS hosts the remote-image import route accepts. Empty disables remote imports.' },
  { name: 'REDIS_URL', scope: 'optional', description: 'A plain Redis server: local development, and the realtime bus when REALTIME_BUS=redis. Beside the Upstash REST credentials, the TCP address (rediss://) of that SAME database: it lets the instant_updates feature flag turn on live push (ADEV-1293) and does not move the cache.' },
  { name: 'REALTIME_BUS', scope: 'optional', description: 'Realtime transport (lib/realtime/bus.ts, AWTD-1459): upstash (default; Upstash REST, polled) or redis (node-redis pub/sub over REDIS_URL, for self-hosted and multi-replica deployments). An unknown value stops the boot.', validate: v => (['upstash', 'redis'].includes(v.trim().toLowerCase()) ? null : 'Must be upstash or redis') },
  { name: 'UPSTASH_REDIS_REST_URL', scope: 'optional', description: 'Serverless Redis. Without it rate limits fall back to a per-instance memory store.', validate: isUrl },
  { name: 'UPSTASH_REDIS_REST_TOKEN', scope: 'optional', description: 'Upstash Redis token.' },
  { name: 'APNS_KEY_P8', scope: 'optional', description: 'ADEV-798: Apple push (APNs) auth key, the full .p8 file contents (\\n escapes allowed). Needs APNS_KEY_ID, APNS_TEAM_ID and APNS_BUNDLE_ID; without all four Apple push is disabled.' },
  { name: 'APNS_KEY_ID', scope: 'optional', description: 'ADEV-798: the 10-character Key ID of the APNs key.' },
  { name: 'APNS_TEAM_ID', scope: 'optional', description: 'ADEV-798: the Apple Developer Team ID.' },
  { name: 'APNS_BUNDLE_ID', scope: 'optional', description: 'ADEV-798: default apns-topic, the iOS app bundle id (a token may carry its own).' },
  { name: 'FCM_SERVICE_ACCOUNT_JSON', scope: 'optional', description: 'ADEV-1509: Android push (FCM) credential, the full contents of a Firebase service-account key file. Without it Android push is disabled.' },
  { name: 'VAPID_PUBLIC_KEY', scope: 'optional', description: 'Web push. Without the pair, push notifications are disabled.' },
  { name: 'VAPID_PRIVATE_KEY', scope: 'optional', description: 'Web push private key.' },
  { name: 'NEXT_PUBLIC_VAPID_PUBLIC_KEY', scope: 'optional', description: 'Web push public key, needed in the browser to subscribe.' },
  { name: 'VAPID_SUBJECT', scope: 'optional', description: 'mailto: contact required by the web-push spec.' },
  { name: 'CORS_ALLOWED_ORIGINS', scope: 'optional', description: 'Extra origins allowed credentialed cross-origin API access, beyond the brand apex and www.' },
  { name: 'TRUSTED_PROXY_DEPTH', scope: 'optional', description: 'Proxy hops whose X-Forwarded-For entries are trusted. 1 is correct on Vercel; a deployment behind an extra proxy MUST raise it or rate limits are keyed on a value the caller chooses.' },

  // ── Encryption ────────────────────────────────────────────────────────────
  { name: 'ENCRYPTION_KEY', scope: 'required', description: 'Encrypts stored user API keys and OAuth credentials at rest. Losing it makes them unrecoverable. Exactly 64 hex characters (openssl rand -hex 32).', validate: isEncryptionKey },
  { name: 'ENCRYPTION_KEY_NEXT', scope: 'optional', description: 'Set ONLY during an ENCRYPTION_KEY rotation: new values are written under it while both keys still decrypt. Unset it once scripts/reencrypt-fields.ts reports nothing left.', validate: isEncryptionKey },
  { name: 'INTERNAL_API_SECRET', scope: 'optional', description: 'Shared secret for the /api/internal/* routes (legacy-usage census, model preferences), matched against the X-Internal-Secret header. Unset leaves those routes unreachable.' },

  // ── AI agents ─────────────────────────────────────────────────────────────
  { name: 'ASTRID_AGENT_EXECUTION_MODE_HONOR_OFF', scope: 'optional', description: 'Set to "true" to honor a stored Off for polling-only mailboxes (codex): getAgentExecutionMode() returns off and the agent queue gives that mailbox no work (AWTD-1563). Off: such a mailbox is always polling and its settings are never read. Default off; rollback is unsetting it.', validate: v => ['true', 'false'].includes(v) ? null : 'Must be true or false' },
  { name: 'ASTRID_RUNTIME_BINDING_RESOLVER', scope: 'optional', description: 'Set to "true" to let a board with an explicit business runtime binding resolve through that binding (AWTD-1667, docs/architecture/BUSINESS_RUNTIME_BINDING_RFC.md §5). A binding that cannot be used is then a visible denial, never a personal fallback. Off: TaskList.runtimeBindingId is never read or queried and every board resolves exactly as before. Default off; rollback is unsetting it.', validate: v => ['true', 'false'].includes(v) ? null : 'Must be true or false' },
  { name: 'RUNTIME_BINDING_AUDIT_OPERATIONAL_DAYS', scope: 'optional', description: 'Days to keep detailed operational runtime-binding audit events (resolution denials, transport attempts, lease renewals) before /api/cron/binding-audit deletes them (AWTD-1670). Default and minimum 90 (Jon, 2026-11-14); a shorter or malformed value is ignored, so this can only extend retention.', validate: retentionDaysProblem },
  { name: 'RUNTIME_BINDING_AUDIT_LIFECYCLE_DAYS', scope: 'optional', description: 'Days to keep runtime-binding lifecycle audit records (consent, approval, revocation, run attribution, exports) after the binding is revoked (AWTD-1670). Records of a binding that is not revoked are never deleted. Default and minimum 90 (Jon, 2026-11-14); set longer if deployment policy or legal review requires it. A shorter or malformed value is ignored.', validate: retentionDaysProblem },
  { name: 'ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS', scope: 'optional', description: 'Set to "true" ONLY on a dedicated single-business deployment to allow admin enrollment of business runtime bindings (AWTD-1668, docs/architecture/BUSINESS_RUNTIME_BINDING_RFC.md §6). Off: creating, changing, verifying, approving, activating and attaching bindings are refused; suspend, revoke and detach still work. With ASTRID_RUNTIME_BINDING_RESOLVER also on, the pilot runs (AWTD-1669): a bound board is discoverable and claimable only by its binding runtime, claims are capacity-fenced, and server-side dispatch stands down. Default off, so the shared hosted service refuses enrollment.', validate: v => ['true', 'false'].includes(v) ? null : 'Must be true or false' },
  { name: 'ASTRID_MESSAGES_SERVICE_BINDING', scope: 'optional', description: 'The id of the runtime binding whose service answers Messages for everyone on this deployment (ADEV-1377, docs/WHITELABELING.md). Read only with ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS=true and a brand of your own; ignored on the shared hosted service. While it is set, no provider key, on-device model or personal computer answers Messages, even if the service is down or suspended. Default unset; rollback is unsetting it.', validate: v => /^[A-Za-z0-9_-]{1,64}$/.test(v) ? null : 'Must be a runtime binding id' },
  // NOT read by the running app. Server-run inference uses the key each USER
  // stores in their own settings, encrypted at rest with ENCRYPTION_KEY — see
  // lib/ai/agent-execution-mode.ts. These four are read only by maintenance and
  // model-probing scripts, so .env.example told operators to configure four
  // keys the deployment never looks at (task 0c387855).
  { name: 'ANTHROPIC_API_KEY', scope: 'tooling', description: 'Claude key for model-probing and maintenance scripts. The app uses per-user keys.' },
  { name: 'OPENAI_API_KEY', scope: 'tooling', description: 'OpenAI key for scripts. The app uses per-user keys.' },
  { name: 'GEMINI_API_KEY', scope: 'tooling', description: 'Gemini key for scripts. The app uses per-user keys.' },
  { name: 'CLAUDE_API_KEY', scope: 'tooling', description: 'Legacy alias for ANTHROPIC_API_KEY, read by older scripts.' },
  // Where server-run inference reaches each provider (AWTD-1467). Unset keeps
  // the public endpoints. Read once in lib/ai/config/provider-endpoints.ts.
  { name: 'OPENAI_BASE_URL', scope: 'optional', description: 'OpenAI-compatible base URL that /chat/completions is appended to. An *.openai.azure.com URL switches to Azure auth (api-key header). Unset means https://api.openai.com/v1.', validate: isUrl },
  { name: 'OPENAI_API_VERSION', scope: 'optional', description: 'Sent as ?api-version= on OpenAI requests; required by most Azure OpenAI endpoints. Unset sends none.' },
  { name: 'ANTHROPIC_BASE_URL', scope: 'optional', description: 'Anthropic base URL that /v1/messages is appended to, e.g. a Microsoft Foundry endpoint. Unset means https://api.anthropic.com.', validate: isUrl },
  { name: 'GEMINI_BASE_URL', scope: 'optional', description: 'Gemini base URL that /v1beta/models/... is appended to. Unset means https://generativelanguage.googleapis.com.', validate: isUrl },
  { name: 'BRAND_ENABLED_AGENTS', scope: 'optional', description: 'Comma-separated agent mailboxes this deployment offers. Unset means all of them.' },
  { name: 'BRAND_ASSISTANT_SERVICE', scope: 'optional', description: 'Provider behind the default assistant for users who have not picked one (claude, openai, gemini, copilot). Unset means claude.' },
  { name: 'CLAUDE_AGENT_EMAIL', scope: 'tooling', description: 'Agent mailbox used by local agent scripts.' },
  { name: 'CLAUDE_AGENT_ID', scope: 'tooling', description: 'Agent user id used by local agent scripts.' },
  // Same idea as CLAUDE_AGENT_ID, but harness-agnostic: the MCP server is run by
  // Claude, Codex and Copilot alike, and only ever needs this when it comments
  // before it has polled — get_agent_queue tells it who it is for free (AWTD-878).
  { name: 'ASTRID_AGENT_ID', scope: 'tooling', description: 'Agent user id the MCP server signs comments as before its first poll.' },
  { name: 'CLAUDE_REMOTE_URL', scope: 'optional', description: 'Endpoint for the remote Claude Code runner.' },
  { name: 'CLAUDE_REMOTE_WEBHOOK_URL', scope: 'optional', description: 'Callback URL the remote runner posts results to.' },
  { name: 'CLAUDE_REMOTE_WEBHOOK_SECRET', scope: 'optional', description: 'Verifies callbacks from the remote Claude Code runner.' },

  // ── GitHub ────────────────────────────────────────────────────────────────
  { name: 'GITHUB_APP_ID', scope: 'optional', description: 'GitHub App id for repository integration.' },
  { name: 'GITHUB_APP_PRIVATE_KEY', scope: 'optional', description: 'GitHub App RSA private key. Without it no App-authenticated call works.' },
  // The GitHub App's own OAuth client (Iv…), distinct from the Issues-sync
  // OAuth app (GITHUB_SYNC_*). /api/github/setup uses it to ask GitHub whether
  // the user can see an installation before linking it (AWTD-1087); without
  // it, linking is refused.
  { name: 'GITHUB_CLIENT_ID', scope: 'optional', description: 'GitHub App OAuth client id. Required to link an App installation.' },
  { name: 'GITHUB_CLIENT_SECRET', scope: 'optional', description: 'GitHub App OAuth client secret. Required to link an App installation.' },
  { name: 'GITHUB_API_URL', scope: 'optional', description: 'GitHub API root. Default https://api.github.com; set for a GHE.com tenant.' },
  { name: 'GITHUB_WEB_URL', scope: 'optional', description: 'GitHub web root for OAuth and links. Default https://github.com.' },
  { name: 'GITHUB_WEBHOOK_SECRET', scope: 'optional', description: 'Verifies GitHub App webhooks.' },
  { name: 'GITHUB_TOKEN', scope: 'tooling', description: 'Personal access token used by maintenance scripts and the gh CLI.' },
  { name: 'GH_TOKEN', scope: 'tooling', description: 'Alternative token name the gh CLI accepts.' },
  { name: 'ASTRID_CORE_GH_TOKEN', scope: 'tooling', description: 'agent-ship: token that can merge astrid-core handoff PRs (AWTD-1682); unset skips core merges.' },
  { name: 'ASTRID_LANDER_GH_TOKEN', scope: 'tooling', description: 'agent-ship: workflow lander token (Agent CI app, Workflows write, web + core); merges only PRs that change .github/workflows/ (ADEV-552); unset keeps those held.' },
  { name: 'ASTRID_SIBLING_GH_TOKEN', scope: 'tooling', description: 'agent-ship: Agent CI token for the sibling repos (ios, windows, android, vscode, code); lands their Dependabot and agent PRs (ADEV-482).' },
  { name: 'GITHUB_REF_NAME', scope: 'tooling', description: 'Actions branch name; isolates retained cloud worker wake state by branch.' },
  { name: 'GITHUB_REPOSITORY', scope: 'tooling', description: 'Actions owner/repo; claim-next lists its open PRs to skip tasks already in one (ADEV-310).' },
  { name: 'GITHUB_RUN_ID', scope: 'tooling', description: 'Actions run id; excludes the current run when restoring retained worker state.' },
  { name: 'GITHUB_STEP_SUMMARY', scope: 'tooling', description: 'Actions job-summary file; check-playwright-flaky appends the flaky-test table (ADEV-298).' },
  { name: 'GITHUB_EVENT_PATH', scope: 'tooling', description: 'Actions event payload file; land-dependabot reads the ship chain depth from it so a follow-up pass stays under CHAIN_LIMIT.' },
  { name: 'GITHUB_OUTPUT', scope: 'tooling', description: 'Actions step-output file; land-and-deploy sets more=true so agent-ship chains another run (ADEV-265).' },
  { name: 'RUNNER_TEMP', scope: 'tooling', description: 'Actions temporary directory for downloading validated cloud wake-state artifacts.' },
  { name: 'GITHUB_SYNC_CLIENT_ID', scope: 'optional', description: 'OAuth app (scope: repo) for two-way GitHub Issues sync — separate from the GitHub App.' },
  { name: 'GITHUB_SYNC_CLIENT_SECRET', scope: 'optional', description: 'Secret for the Issues-sync OAuth app.' },
  { name: 'GITHUB_SYNC_WEBHOOK_SECRET', scope: 'optional', description: 'Verifies Issues-sync webhooks.' },
  { name: 'GITHUB_COPILOT_CLIENT_ID', scope: 'optional', description: 'Per-user Copilot OAuth, so inference bills each user’s own subscription.' },
  { name: 'GITHUB_COPILOT_CLIENT_SECRET', scope: 'optional', description: 'Copilot OAuth secret.' },
  // Read by the Copilot SDK itself rather than by this codebase, so the scanner
  // cannot see it; documented because an operator may need to set it.
  { name: 'COPILOT_CLI_URL', scope: 'optional', readExternally: true, description: 'External headless Copilot runtime. Unset uses the SDK’s bundled one.' },

  // ── Google sync ───────────────────────────────────────────────────────────
  { name: 'GOOGLE_SYNC_CLIENT_ID', scope: 'optional', description: 'OAuth app for Google Tasks sync — separate from sign-in.' },
  { name: 'GOOGLE_SYNC_CLIENT_SECRET', scope: 'optional', description: 'Secret for the Google Tasks sync OAuth app.' },
  { name: 'LIST_IMAGE_GEN_API_KEY', scope: 'tooling', description: 'OpenAI key for the offline list-image generation script.' },

  // ── MCP ───────────────────────────────────────────────────────────────────
  { name: 'ASTRID_API_BASE_URL', scope: 'optional', description: 'API base the standalone MCP servers call. Defaults to this brand’s own origin.', validate: isUrl },
  { name: 'ASTRID_AGENT_WAKE', scope: 'optional', description: 'Enables the opt-in event-driven agent wake (AWTD-1556) only when set to "on"; unset or any other value queues no wake and changes nothing.' },
  { name: 'ASTRID_AGENT_WAKE_LISTS', scope: 'optional', description: 'Comma-separated board IDs whose polling worker is woken by repository_dispatch when work becomes runnable; an entry may be "boardId=owner/repo" to name the repository, else the board\'s connected one. Ignored unless ASTRID_AGENT_WAKE is "on"; empty enrolls no boards.' },
  { name: 'ASTRID_FLEET_HEARTBEAT_REPOSITORY', scope: 'optional', description: 'owner/repo whose fleet-heartbeat.yml the waiting-settle cron starts once an hour, and landing-watch.yml every ten minutes, by repository_dispatch (ADEV-676, ADEV-1501), through the GitHub App. Unset sends nothing; the workflows\' own schedules still run.' },
  { name: 'ASTRID_TOKEN_SCOPE_ENFORCEMENT', scope: 'optional', description: 'Holds access tokens minted with explicit scopes to those scopes (AWTD-1567): off (default; unset or any other value), canary (only owners in ASTRID_TOKEN_SCOPE_ENFORCEMENT_USERS) or on (all). Unscoped tokens keep * regardless. Rollback = off.', validate: v => (['off', 'canary', 'on'].includes(v.trim()) ? null : 'Must be off, canary, or on') },
  { name: 'ASTRID_TOKEN_SCOPE_ENFORCEMENT_USERS', scope: 'optional', description: 'Comma-separated user ids whose explicitly scoped access tokens are enforced while ASTRID_TOKEN_SCOPE_ENFORCEMENT is canary. Ignored otherwise.' },
  { name: 'ASTRID_API_URL', scope: 'tooling', description: 'API base used by the SDK and local scripts.', validate: isUrl },
  { name: 'ASTRID_API_BASE', scope: 'tooling', description: 'Legacy alias read by older scripts.' },
  { name: 'ASTRID_OAUTH_CLIENT_ID', scope: 'optional', description: 'OAuth client the MCP server authenticates as.' },
  { name: 'ASTRID_OAUTH_CLIENT_SECRET', scope: 'optional', description: 'Secret for that OAuth client.' },
  { name: 'ASTRID_OAUTH_LIST_ID', scope: 'optional', description: 'Default list the MCP server scopes to.' },
  { name: 'ASTRID_WEBHOOK_SECRET', scope: 'optional', description: 'Verifies inbound AI-agent webhooks.' },
  { name: 'MCP_TOKEN', scope: 'tooling', description: 'MCP token used by local validation scripts.' },
  { name: 'ASTRID_THROUGHPUT_TASK_ID', scope: 'tooling', description: 'Task that receives the weekly fleet throughput comment (ADEV-631); unset prints the report instead.' },
  { name: 'ASTRID_CORE_PUSH', scope: 'tooling', description: 'Set by agent-run.yml: 1 when the runner can push to astrid-core, 0 when it cannot, so claim-next-fixall-task.ts skips core tasks.' },
  { name: 'ASTRID_STANDING_LIST_ID', scope: 'optional', description: 'The standing work list (ADEV-638). Its owner-created Ready tasks are offered, one per poll, to a caller that passes standing=true when every queue is empty. Also claimable.' },
  { name: 'ASTRID_STANDING_DAILY_CAP', scope: 'optional', description: 'Standing items one agent may take in 24 hours (ADEV-638). Default 3.' },
  { name: 'ASTRID_QUEUE_SPILL', scope: 'optional', description: 'Per-board spill settings for get_agent_queue (ADEV-452), JSON keyed by board id: {"<listId>":{"enabled":false,"thresholdMinutes":90}}. Default: on, 45 minutes. Unreadable means the default.' },
  { name: 'ASTRID_FIXALL_EPHEMERAL', scope: 'tooling', description: 'Set to 1 by agent-run.yml on a cloud runner: claim-next-fixall-task.ts then passes over a [mac] task, which needs a Mac the runner lacks (ADEV-338).' },
  { name: 'ASTRID_FIXALL_STATE_DIR', scope: 'tooling', description: 'Overrides the per-host fixall state directory that holds the machine-wide unattended-run lock (fixall-session.ts --machine, ADEV-450); tests use it.' },
  { name: 'ASTRID_PREDEPLOY_FILE_TASKS', scope: 'tooling', description: 'Predeploy files a "Predeploy Failed" board task only when HEAD is on origin/main (ADEV-31); 1 forces filing, 0 forbids it.' },
  { name: 'RISK_CONTROLS_EXTRA_TEST_DIR', scope: 'tooling', description: 'A folder of test files check:risk-controls scans as well; its own test puts fixtures there so nothing under tests/ appears or vanishes mid-run (AWTD-1397).' },
  { name: 'TEST_CLOCK_EXTRA_DIR', scope: 'tooling', description: 'A folder of test files check:test-clock scans as well; its own test puts fixtures there (ADEV-544).' },
  { name: 'ASTRID_RUN_STARTED_AT', scope: 'tooling', description: 'Set by agent-run.yml when the agent starts: heartbeat-held-claims.ts renews only claim leases taken since then (ADEV-37).' },
  { name: 'ASTRID_CHAT_LOG', scope: 'tooling', description: 'Set by the Windows sign-in launcher of `astrid-agent chat`: the file the helper also writes its output to, since it has no window (ADEV-1308).' },
  { name: 'ASTRID_WORKER_ID', scope: 'tooling', description: 'The worker id (device or cloud slot) a run claimed under, e.g. ios-mac/claude-code/1: heartbeat-held-claims.ts sends it and renews only that worker’s claims (ADEV-448).' },
  { name: 'ASTRID_FIXALL_CLAIMS_FILE', scope: 'tooling', description: 'Set by the scheduled /fixall runner: where claim-fixall-task.ts records a run’s claims so any left in Doing are released after it.' },
  { name: 'ASTRID_FIXALL_HARNESS', scope: 'tooling', description: 'Explicit polling harness selector; controls queue identity and retained cloud wake-state scope.' },
  { name: 'AGENT_QUEUE_DUE_FIRST', scope: 'optional', description: 'Agent queue selection mode: off preserves legacy selection (default), shadow compares and returns the legacy result, and on selects due tasks before the page cap. Set back to off to roll back.', validate: v => (['off', 'shadow', 'on'].includes(v.trim()) ? null : 'Must be off, shadow, or on') },
  { name: 'ASTRID_AGENT_CODER_KEY', scope: 'tooling', description: 'Agent Coder app private key (PEM) for scripts/agent-gh-token.ts. Normally read from the OS keystore, never from a dotenv file; this override is for tests (ADEV-563).' },
  { name: 'ASTRID_AGENT_CODER_KEY_FILE', scope: 'tooling', description: 'Path to a file holding the Coder app private key, read instead of the keystore by scripts/agent-gh-token.ts (ADEV-563).' },
  { name: 'ASTRID_AGENT_GH_REPOS', scope: 'tooling', description: 'Comma-separated repos the minted Coder app token is scoped to (default set in scripts/agent-gh-token.ts, ADEV-563).' },
  { name: 'CODER_APP_ID', scope: 'tooling', description: 'Agent Coder GitHub App id; falls back to the keystore entry astrid-agent-coder-app-id (ADEV-563).' },
  { name: 'FIXALL_CLAIM_BOARD_IDS', scope: 'optional', description: 'Boards an atomic /fixall claim may target. A security allowlist; unset keeps the default brand’s own boards, and none for any other brand.' },

  // ── Brand ─────────────────────────────────────────────────────────────────
  { name: 'NEXT_PUBLIC_BRAND_NAME', scope: 'optional', description: 'Short product name.' },
  { name: 'NEXT_PUBLIC_BRAND_TITLE', scope: 'optional', description: 'Full product title for <title>, OpenGraph and the manifest.' },
  { name: 'NEXT_PUBLIC_BRAND_TAGLINE', scope: 'optional', description: 'One-line description used in metadata.' },
  { name: 'NEXT_PUBLIC_BRAND_DOMAIN', scope: 'optional', description: 'Apex domain, no scheme. Drives the redirect target, CORS allow-list and base URL.', validate: isDomain },
  { name: 'NEXT_PUBLIC_BRAND_SUPPORT_EMAIL', scope: 'optional', description: 'Support address shown to users.', validate: isEmail },
  { name: 'NEXT_PUBLIC_BRAND_INBOUND_TASK_EMAIL', scope: 'optional', description: 'Address that turns inbound email into tasks.', validate: isEmail },
  { name: 'NEXT_PUBLIC_BRAND_ACCENT_COLOR', scope: 'optional', description: 'Accent colour: default list colour, focus ring, email chrome, theme_color.', validate: isHexColour },
  { name: 'NEXT_PUBLIC_BRAND_ACCENT_HOVER_COLOR', scope: 'optional', description: 'The accent under the pointer. Leave unset: derived from the accent by astrid-core\'s brandColors rule at build (scripts/lib/brand-colors.mjs). A stated value wins; the native apps read it too.', validate: isHexColour },
  { name: 'NEXT_PUBLIC_BRAND_ACCENT_INK_COLOR', scope: 'optional', description: 'The accent as text on a light card. Leave unset: derived by astrid-core\'s brandColors rule at build. A stated value wins.', validate: isHexColour },
  { name: 'NEXT_PUBLIC_BRAND_ACCENT_INK_DARK_COLOR', scope: 'optional', description: 'The accent as text on a dark card. Leave unset: derived by astrid-core\'s brandColors rule at build. A stated value wins.', validate: isHexColour },
  { name: 'NEXT_PUBLIC_BRAND_AGENT_NAME', scope: 'optional', description: 'Display name of the built-in assistant identity.' },
  { name: 'BRAND_AGENT_EMAIL_DOMAIN', scope: 'optional', description: 'Domain for agent mailboxes. Defaults to the brand domain.', validate: isDomain },
  { name: 'BRAND_APPLE_APP_IDS', scope: 'optional', description: 'Comma-separated <TEAM ID>.<bundle id> values named in apple-app-site-association for passkeys and universal links. Unset serves the default file.' },
  { name: 'BRAND_ANDROID_APP_LINKS', scope: 'optional', description: 'Comma-separated <package>:<sha256 Play app-signing fingerprint> pairs served in assetlinks.json for Android verified links. Unset serves no file (404).', validate: androidAppLinksProblem },
  { name: 'BRAND_INHERIT_ASTRID_IDENTITY', scope: 'optional', description: 'Build-time. Comma-separated brand identity variables a partner build keeps on the default value on purpose; the identity check stops warning about them.' },
  { name: 'BRAND_STRICT_IDENTITY', scope: 'optional', description: 'Build-time. true fails a partner build that leaves an unacknowledged identity variable on the default value, instead of only warning.' },
  { name: 'NEXT_PUBLIC_BRAND_LOGO', scope: 'optional', description: 'Path to the mascot/character artwork.' },
  { name: 'NEXT_PUBLIC_BRAND_ICON', scope: 'optional', description: 'The source icon every icon size is generated from: a .png path under /icons/, /images/ or /brand-assets/.', validate: brandIconSourceProblem },
  { name: 'NEXT_PUBLIC_BRAND_ICON_SMALL', scope: 'optional', description: 'Path to the small square app mark.' },
  { name: 'NEXT_PUBLIC_BRAND_WORDMARK', scope: 'optional', description: 'Wordmark as drawn in the header lockup.' },
  { name: 'NEXT_PUBLIC_BRAND_SLOGAN', scope: 'optional', description: 'Short slogan beside the wordmark.' },
  { name: 'NEXT_PUBLIC_BRAND_APP_STORE_URL', scope: 'optional', description: 'App Store listing. Empty string hides the download button entirely.' },
  { name: 'NEXT_PUBLIC_BRAND_APP_URL_SCHEME', scope: 'optional', description: 'Custom URL scheme the native apps register, without "://". The desktop sign-in hand-off returns the browser to <scheme>://auth/callback, so a fork shipping its own apps must set it or the hand-off deep-links into someone else\'s application.', validate: isUrlScheme },
  { name: 'NEXT_PUBLIC_BRAND_FEEDBACK_LIST_ID', scope: 'optional', description: "The public list this deployment's Report an Issue opens, served on /api/v1/capabilities as brand.feedbackListId. Empty string means no in-app feedback list (clients open the web); unset inherits the default brand's list (lib/brand/config.ts).", validate: (v) => (v === '' || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? null : 'Must be a list id (UUID), or empty for none') },
  { name: 'NEXT_PUBLIC_BRAND_GITHUB_APP_SLUG', scope: 'optional', description: 'Slug of the GitHub App users install.' },
  { name: 'NEXT_PUBLIC_BRAND_DEFAULT_THEME', scope: 'optional', description: 'Theme a visitor starts on before choosing: light, dark or ocean. A stored choice still wins.' },
  { name: 'NEXT_PUBLIC_BRAND_WWW_REDIRECT', scope: 'optional', description: 'Set to false when the brand domain is itself a subdomain (no www host): stops the apex→www redirect.' },
  { name: 'NEXT_PUBLIC_BRAND_FONT_FAMILY', scope: 'optional', description: 'CSS font-family stack for the whole app. Unset keeps the bundled Inter.' },
  { name: 'ASTRID_RUNTIME_BRAND', scope: 'optional', description: 'true in an image that takes its brand at runtime (the self-hosted image sets it at build and start): pages render per request and the brand reaches the browser from the server. Unset on the hosted deployment.' },
  { name: 'BRAND_PROFILE', scope: 'optional', description: 'Self-hosted image: path to a mounted brands/*.brand.json, applied at container start (deploy/self-host/load-env.mjs).' },
  { name: 'BRAND_ASSETS_DIR', scope: 'optional', description: 'Self-hosted image: a mounted directory served at /brand-assets/, for a partner logo and source icon without a rebuild.' },
  { name: 'NEXT_PUBLIC_BRAND_OPERATOR_NAME', scope: 'optional', description: 'Legal entity named in the Terms, Privacy Policy and copyright line. Unset: the default operator while the deployment keeps the default name and domain; for a partner, no operator is named and the copyright line is left out (AWTD-1640).' },
  { name: 'NEXT_PUBLIC_BRAND_TERMS_URL', scope: 'optional', description: "The operator's own Terms of Service URL. Unset serves the built-in /terms page.", validate: isUrl },
  { name: 'NEXT_PUBLIC_BRAND_PRIVACY_URL', scope: 'optional', description: "The operator's own Privacy Policy URL. Unset serves the built-in /privacy page.", validate: isUrl },
  { name: 'NEXT_PUBLIC_BRAND_COPY', scope: 'optional', description: 'JSON overriding the brand voice — reminder nags and default-list captions.' },

  // ── Capabilities ──────────────────────────────────────────────────────────
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_AUTH_GOOGLE', scope: 'optional', description: 'Google sign-in. At least one auth method must remain enabled.' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_AUTH_APPLE', scope: 'optional', description: 'Sign in with Apple.' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_AUTH_PASSKEY', scope: 'optional', description: 'WebAuthn passkeys.' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_SYNC_GOOGLE_TASKS', scope: 'optional', description: 'Google Tasks sync.' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_SYNC_GITHUB_ISSUES', scope: 'optional', description: 'GitHub Issues sync, including its webhook and cron.' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_MCP', scope: 'optional', description: 'MCP server and its discovery documents.' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_OPENCLAW', scope: 'optional', description: 'User-operated Custom Agents over OAuth, REST and SSE.' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_CHATGPT_ACTIONS', scope: 'optional', description: 'OpenAPI and ai-plugin discovery documents.' },
  { name: 'NEXT_PUBLIC_BRAND_AUTH_PROVIDERS', scope: 'optional', description: 'Ordered sign-in providers: github, google, apple, passkey, sso. Unset = the legacy ENABLE_AUTH_* switches.' },
  { name: 'AUTH_SSO_ISSUER', scope: 'optional', description: 'OIDC issuer URL for deployment-level SSO. Required when sso is listed.' },
  { name: 'AUTH_SSO_CLIENT_ID', scope: 'optional', description: 'OIDC client id for SSO. Required when sso is listed.' },
  { name: 'AUTH_SSO_CLIENT_SECRET', scope: 'optional', description: 'OIDC client secret for SSO. Required when sso is listed.' },
  { name: 'AUTH_SSO_DOMAINS', scope: 'optional', description: 'Comma-separated email domains the SSO IdP may vouch for. Required when sso is listed.' },
  { name: 'AUTH_SSO_LABEL', scope: 'optional', description: 'Button label for SSO, e.g. "Acme SSO". Default "SSO".' },
  { name: 'APPLE_SERVICES_ID', scope: 'optional', description: 'Sign in with Apple on web: the Services ID (web client id). One of four; all four show the web Apple button.' },
  { name: 'APPLE_TEAM_ID', scope: 'optional', description: 'Sign in with Apple on web: the Apple Developer team id that signs the client secret.' },
  { name: 'APPLE_KEY_ID', scope: 'optional', description: 'Sign in with Apple on web: the id of the Sign in with Apple .p8 key.' },
  { name: 'APPLE_PRIVATE_KEY', scope: 'optional', description: 'Sign in with Apple on web: the .p8 key PEM (escaped \\n accepted).' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_CODING_AGENT', scope: 'optional', description: 'The GitHub App coding agent, independent of Issues sync (AWTD-1094).' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_EMAIL_TO_TASK', scope: 'optional', description: 'Creating tasks by emailing the inbound address.' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_CALENDAR_FEED', scope: 'optional', description: 'Public .ics calendar feed.' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_PROJECT_MODE', scope: 'optional', description: 'Projects and status boards. Off compiles back to the single-player to-do app.' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_TASK_COST', scope: 'optional', description: 'Per-task cost tracking.' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_GOAL_SIGNALS', scope: 'optional', description: 'Goal signals: metric sources, experiments and impact estimates for project goals. OFF unless set to true; requires Project Mode (ADEV-269).' },
  { name: 'ASTRID_SPEECH_MODEL', scope: 'optional', description: 'Server-only. Where clients download the on-device speech model for voice add-task, published in /api/v1/capabilities as speech. Unset: the default identity (IS_ASTRID_IDENTITY) offers WhisperKit large-v3 turbo from Hugging Face and other brands offer nothing; off turns it off; JSON { endpoint, repo, variant, sizeBytes } names a model (ADEV-768).' },
  { name: 'ASTRID_SIGNAL_SERVICES', scope: 'optional', description: 'Server-only. JSON [{ key, kind, name, baseUrl, secretEnv }]: the outside services this environment offers for goal signals. kind is metric, experiment or estimator; secretEnv names the variable holding the credential, never the credential itself (ADEV-269).' },
  { name: 'ASTRID_SIGNALS_BUILTIN_ESTIMATOR', scope: 'optional', description: 'Server-only. The built-in impact estimator, which uses the requesting user own key. On unless set to false (ADEV-269).' },
  { name: 'ASTRID_SIGNALS_ALLOW_CUSTOM_ENDPOINTS', scope: 'optional', description: 'Server-only. Lets a project owner enter their own signal service URL, which then passes the outbound guard. OFF unless set to true (ADEV-269).' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_GITHUB_PROJECTS', scope: 'optional', description: 'GitHub Projects as a task backend. OFF unless set to true; never set for the default hosted deployment (spec D5).' },
  { name: 'NEXT_PUBLIC_BRAND_ENABLE_GITHUB_AGENT_LABELS', scope: 'optional', description: 'On GitHub Projects boards, mirror an AI agent assignment as an agent:<name> label on the issue. OFF unless set to true (spec C3).' },

  // ── Analytics and observability ───────────────────────────────────────────
  // No third-party analytics client. Product analytics are server-side
  // (lib/analytics-events.ts, backed by the database).
  { name: 'LOG_LEVEL', scope: 'optional', description: 'Global pino level. Defaults to info in production, debug otherwise. Per-module override: LOG_LEVEL_<MODULE>, e.g. LOG_LEVEL_SSE_UTILS=debug.' },
  { name: 'LOG_TO_STDERR', scope: 'tooling', description: 'Set to 1 to send pino output to stderr. Required by the stdio MCP server, where stdout is the JSON-RPC channel and a log line is a malformed frame.' },
  { name: 'OTEL_SERVICE_NAME', scope: 'optional', description: 'Service name reported to tracing.' },
  { name: 'NEXT_PUBLIC_DEBUG_PERMISSIONS', scope: 'tooling', description: 'Logs permission decisions in the browser.' },
  { name: 'ASTRID_CORE_RULES', scope: 'optional', description: 'How astrid-core (packages/astrid-rules) takes part in search-query parsing and repeating-task rollover on the Node runtime. Unset: the core decides and the TypeScript rules are the fail-safe fallback (compared only for board drops and the Waiting lane since AWTD-1608). "shadow": the TypeScript decides; the core is compared for board drops and the Waiting lane and not asked for the rest. "off": the core is not loaded. The rollback for AWTD-1062 and AWTD-1063 without a code revert. List permissions ignore it since ADEV-304: the core is their only rule, and the server does not boot without it.' },
  { name: 'NEXT_PUBLIC_ASTRID_CORE_RULES_BROWSER', scope: 'optional', description: 'astrid-core in the browser (AWTD-1586): loads packages/astrid-rules/web, the browser\'s only list-permissions rule since ADEV-304 (the app shell waits for it), and routes quick-add smart parse through core smartParse. On unless "off"; "off" draws the app read-only with a notice. Build-time (NEXT_PUBLIC_), so changing it is a redeploy.' },
  { name: 'ASTRID_CORE_RULES_SAMPLE', scope: 'optional', description: 'In decide mode, compare the core with the TypeScript rules on 1 decision in N (default 20; 1 compares every decision). Health counts stay comparisons only (AWTD-1591). Since AWTD-1608 it applies only to board drops and the Waiting lane: listAccess, searchParse, nextOccurrence and board columns are no longer compared.' },
  { name: 'WAITING_ENFORCE_NATIVE', scope: 'optional', description: 'The Waiting rule (a move into Waiting needs a future date or a task to wait on) for native apps. "lenient" (default): a condition-less move from the iOS, Mac, Windows or Android app is let through, logged and counted on /api/health, because shipped builds have no Waiting picker. "enforce": refused with 422 WAITING_NEEDS_CONDITION like every other client.' },
  { name: 'WAITING_SETTLE_MODE', scope: 'optional', description: 'The scheduled Waiting settle job (/api/cron/waiting-settle): "off", "dry-run" (default; writes nothing, logs and returns the planned moves) or "apply" (wakes due Waiting tasks to Ready and parks dated Ready tasks in Waiting, through astrid-core waitingSettle).' },
  { name: 'WAITING_BACKFILL_MODE', scope: 'optional', description: 'The one-off Waiting backfill in the same job: "off", "dry-run" (default; reports only) or "apply" (assigned Waiting tasks that have a condition are unassigned; Waiting tasks with no condition go to Inbox, keeping their assignee). Read the admin dry-run report before setting apply.' },

  // ── Apple / App Store ─────────────────────────────────────────────────────
  { name: 'TESTFLIGHT_PUBLIC_LINK', scope: 'optional', description: 'Public TestFlight join link shown on the download page.' },
  { name: 'APPLE_APP_STORE_APP_ID', scope: 'tooling', description: 'App Store app id used by release scripts.' },
  { name: 'APPLE_ASC_ISSUER_ID', scope: 'tooling', description: 'App Store Connect API issuer id.' },
  { name: 'APPLE_ASC_KEY_ID', scope: 'tooling', description: 'App Store Connect API key id.' },
  { name: 'APPLE_ASC_PRIVATE_KEY', scope: 'tooling', description: 'App Store Connect API private key.' },
  { name: 'ASC_ENV_FILE', scope: 'tooling', description: 'Path to a credentials file outside the repositories holding the four APPLE_* App Store Connect values; scripts/lib/asc-env-file.ts fills any that .env.local leaves unset. Shared with astrid-ios.' },
  { name: 'ASC_APP_ID', scope: 'tooling', description: 'Short alias for APPLE_APP_STORE_APP_ID read by lib/app-store-connect-client.ts.' },
  { name: 'ASC_ISSUER_ID', scope: 'tooling', description: 'Short alias for APPLE_ASC_ISSUER_ID.' },
  { name: 'ASC_KEY_ID', scope: 'tooling', description: 'Short alias for APPLE_ASC_KEY_ID.' },
  { name: 'ASC_PRIVATE_KEY', scope: 'tooling', description: 'Short alias for APPLE_ASC_PRIVATE_KEY.' },

  // ── Deployment tooling ────────────────────────────────────────────────────
  { name: 'VERCEL_TOKEN', scope: 'tooling', description: 'Vercel CLI token for deploy scripts.' },
  { name: 'VERCEL_API_TOKEN', scope: 'tooling', description: 'Vercel REST API token for log and deployment queries.' },
  { name: 'VERCEL_TEAM_ID', scope: 'tooling', description: 'Vercel team scope for API queries, and the team the brand deploy scripts target (defaults to the hosted service’s).' },
  { name: 'VERCEL_SCOPE', scope: 'tooling', description: 'Vercel CLI --scope (team slug) for the brand deploy scripts. Defaults to the hosted service’s; a partner on their own account sets it.' },
  { name: 'VERCEL_PROJECT_ID', scope: 'tooling', description: 'Vercel project scope for API queries.' },
  { name: 'VERCEL_GIT_EMAIL', scope: 'tooling', description: 'Git author email for agent commits; must be a Vercel team member.' },
  { name: 'VERCEL_GIT_NAME', scope: 'tooling', description: 'Git author name for agent commits.' },
  { name: 'NEON_API_KEY', scope: 'tooling', description: 'Neon org API key; provisions partner databases (scripts/provision-brand-database.ts).' },
  { name: 'NEXT_OUTPUT', scope: 'tooling', description: 'standalone builds the self-contained server the Dockerfile ships (next.config.mjs). Unset on Vercel, which bundles its own way.' },
  { name: 'CRON_CONFIG', scope: 'tooling', description: 'Self-hosted cron runner: the vercel.json it reads the job list from. Default ./vercel.json.' },
  { name: 'SMOKE_BASE_URL', scope: 'tooling', description: 'scripts/self-host-smoke.ts: the origin of the stack to check. Default http://localhost:3000.' },
  { name: 'SMOKE_SMTP_URL', scope: 'tooling', description: 'scripts/self-host-smoke.ts: the compose mail sink as this machine reaches it (smtp://localhost:1025). With SMOKE_MAILPIT_URL, one email is sent through the SMTP transport and read back (AWTD-1466).' },
  { name: 'SMOKE_MAILPIT_URL', scope: 'tooling', description: 'scripts/self-host-smoke.ts: the mail sink\'s HTTP API (http://localhost:8025), where the smoke email is read back.' },
  { name: 'SMOKE_BRAND_PROFILE', scope: 'tooling', description: 'scripts/self-host-smoke.ts: the brand profile the stack was started with, on this machine. Pages, manifest and icons are then checked against its `expect` block (AWTD-1606).' },
  { name: 'SMOKE_BRAND_ASSETS_DIR', scope: 'tooling', description: 'scripts/self-host-smoke.ts: the directory mounted as the container\'s BRAND_ASSETS_DIR, on this machine. /brand-assets/* artwork must be its files byte for byte (AWTD-1606).' },
  { name: 'DRILL_STATE', scope: 'tooling', description: 'scripts/white-label-drill.ts: the file its phases share, holding the test people and what they made (ADEV-1373).' },
  { name: 'CRON_BASE_URL', scope: 'tooling', description: 'Self-hosted cron runner (scripts/cron-runner.mjs): the origin it calls the cron routes on. Defaults to NEXTAUTH_URL.' },
  { name: 'JOB_WORKER_INTERVAL_MS', scope: 'tooling', description: 'Self-hosted job worker (scripts/job-worker.mjs): how long it waits between drains of the job queue when idle. Default 10000.' },
  { name: 'NEXT_DEV_PORT', scope: 'tooling', description: 'Preferred port for the dev server.' },
  { name: 'CHECK_REUSE_STRICT', scope: 'tooling', description: 'Forces check:reuse into strict mode.' },
  { name: 'API_BOUNDARY_BASE', scope: 'tooling', description: 'Git ref the API-boundary guard diffs against.' },

  // ── Test-only ─────────────────────────────────────────────────────────────
  { name: 'PLAYWRIGHT_TEST_BASE_URL', scope: 'tooling', description: 'Base URL for end-to-end runs.' },
  { name: 'PLAYWRIGHT_TEST_EMAIL', scope: 'tooling', description: 'Account used by authenticated e2e runs.' },
  { name: 'PLAYWRIGHT_TEST_PASSWORD', scope: 'tooling', description: 'Password for that account.' },
  { name: 'PLAYWRIGHT_AUTHENTICATED', scope: 'tooling', description: 'Marks an authenticated e2e project.' },
  { name: 'TZ', scope: 'tooling', description: 'Process timezone; the main unit suite pins it to UTC (vitest.config.ts).' },
  { name: 'ASTRID_TEST_TZ', scope: 'tooling', description: 'Runs the unit suite in another timezone, to find zone-dependent tests.' },
  { name: 'TEST_EMAIL', scope: 'tooling', description: 'Recipient for email test scripts.' },
  { name: 'TEST_USER_ID', scope: 'tooling', description: 'User id used by local test scripts.' },
  { name: 'COMMENT_AUTHOR_ID', scope: 'tooling', description: 'Author id used by comment test scripts.' },
  { name: 'ASTRID_BUGS_LIST_ID', scope: 'tooling', description: 'List id used by feedback scripts.' },
  { name: 'ASTRID_FEEDBACK_LIST_ID', scope: 'tooling', description: 'List id used by feedback scripts.' },
  { name: 'ASTRID_IOS_LIST_ID', scope: 'tooling', description: 'iOS board id used by cross-repo filing scripts.' },
  { name: 'ASTRID_BENCH_TOKEN', scope: 'tooling', description: 'Access token on a preview or local dev server for the agent-integration benchmark (AWTD-1551); never production.' },
  { name: 'ASTRID_BENCH_CLIENT_ID', scope: 'tooling', description: 'Optional client-credentials id on the benchmark target, for the stdio MCP scenario (AWTD-1551).' },
  { name: 'ASTRID_BENCH_CLIENT_SECRET', scope: 'tooling', description: 'Optional client-credentials secret on the benchmark target, for the stdio MCP scenario (AWTD-1551).' },
  { name: 'ASTRID_WEB_LIST_ID', scope: 'tooling', description: 'Web board id the public-request intake files into; defaults to the web board in docs/FIXALL_WORKFLOW.md (AWTD-1656).' },
  { name: 'ASTRID_IOS_LIST_NAME', scope: 'tooling', description: 'iOS board name used by cross-repo filing scripts.' },
  { name: 'ASTRID_IOS_GITHUB_TOKEN', scope: 'tooling', description: 'Token for filing issues on the iOS repository.' },

  { name: 'XDG_CACHE_HOME', scope: 'tooling', description: 'Linux cache dir; the /fixall seen-file lives under it off macOS, so an operator can relocate it (scripts/lib/fixall-seen-file.ts).' },

  // ── Platform-injected (never authored by an operator) ─────────────────────
  { name: 'NODE_ENV', scope: 'platform', description: 'Set by the runtime.' },
  { name: 'NEXT_RUNTIME', scope: 'platform', description: 'nodejs | edge, set by Next.js; instrumentation.ts reads it to load Node-only code.' },
  { name: 'CI', scope: 'platform', description: 'Set by the CI runner.' },
  { name: 'PORT', scope: 'platform', description: 'Set by the host.' },
  { name: 'HOSTNAME', scope: 'platform', description: 'Set by the host.' },
  { name: 'VERCEL', scope: 'platform', description: 'Set by Vercel when building or running on their platform.' },
  { name: 'VERCEL_ENV', scope: 'platform', description: 'production | preview | development, set by Vercel.' },
  { name: 'VERCEL_URL', scope: 'platform', description: 'Deployment URL, set by Vercel.' },
  { name: 'VERCEL_BRANCH_URL', scope: 'platform', description: 'Stable branch-alias URL of a preview deployment, set by Vercel; the hosted /mcp hop targets it (ADEV-337).' },
  { name: 'VERCEL_GIT_COMMIT_SHA', scope: 'platform', description: 'Commit SHA, set by Vercel.' },
  { name: 'VERCEL_DEPLOYMENT_ID', scope: 'platform', description: 'Deployment id, set by Vercel; stamps cache-metrics windows so a fleet aggregate can be attributed to a build.' },
  { name: 'NEXT_PUBLIC_VERCEL_ENV', scope: 'platform', description: 'VERCEL_ENV inlined for the client (next.config.mjs). Google sign-in bounces through the brand domain only when it is preview (lib/auth-host.ts).' },
  { name: 'NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA', scope: 'platform', description: 'Commit SHA exposed to the client, set by Vercel.' },
  { name: 'GIT_COMMIT_SHA', scope: 'platform', description: 'Commit SHA in non-Vercel builds.' },
  { name: 'GITHUB_SHA', scope: 'platform', description: 'Commit SHA in a GitHub Actions build, where the production deploy builds (next.config.mjs).' },
  { name: 'NEXT_PUBLIC_APP_VERSION', scope: 'platform', description: 'This web build\'s short commit sha, inlined by next.config.mjs and sent as x-app-version for analytics (ADEV-936).' },
  { name: '__NEXT_PRIVATE_ORIGIN', scope: 'platform', description: 'Internal Next.js value; read only as a fallback.' },
]

export const ENV_BY_NAME: Map<string, EnvVar> = new Map(ENV_VARS.map((v) => [v.name, v]))

/** Variables an operator is expected to author, i.e. what belongs in .env.example. */
export function documentedVars(): EnvVar[] {
  return ENV_VARS.filter((v) => v.scope === 'required' || v.scope === 'optional')
}

/** Variables whose absence in production is an outage. */
export function requiredVars(): EnvVar[] {
  return ENV_VARS.filter((v) => v.scope === 'required')
}

/** Stored Off for polling-only mailboxes (AWTD-1563). Anything except an explicit opt-in keeps them always polling. */
export function agentExecutionModeHonorOffEnabled(): boolean {
  return process.env.ASTRID_AGENT_EXECUTION_MODE_HONOR_OFF === 'true'
}

/** Explicit business runtime bindings (AWTD-1667). Anything except an explicit opt-in leaves them unread. */
export function runtimeBindingResolverEnabled(): boolean {
  return process.env.ASTRID_RUNTIME_BINDING_RESOLVER === 'true'
}

/**
 * The raw retention overrides for runtime-binding audit events (AWTD-1670).
 * lib/runtime-binding/audit-retention.ts decides what they mean, and never lets
 * one shorten a window below Jon's ninety days.
 */
export function runtimeBindingAuditRetentionEnv(): {
  RUNTIME_BINDING_AUDIT_OPERATIONAL_DAYS?: string
  RUNTIME_BINDING_AUDIT_LIFECYCLE_DAYS?: string
} {
  return {
    RUNTIME_BINDING_AUDIT_OPERATIONAL_DAYS: process.env.RUNTIME_BINDING_AUDIT_OPERATIONAL_DAYS,
    RUNTIME_BINDING_AUDIT_LIFECYCLE_DAYS: process.env.RUNTIME_BINDING_AUDIT_LIFECYCLE_DAYS,
  }
}

/**
 * Is this a dedicated single-business deployment that may enroll runtime
 * bindings (AWTD-1668)? Anything except an explicit opt-in refuses enrollment.
 */
export function runtimeBindingEnrollmentEnabled(): boolean {
  return process.env.ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS === 'true'
}

/** The raw setting. lib/messages-service-setting.ts decides whether it counts here. */
export function messagesServiceBindingSetting(): string | null {
  return process.env.ASTRID_MESSAGES_SERVICE_BINDING?.trim() || null
}

/**
 * The runtime-binding pilot (AWTD-1669): queue scoping, fenced claims and
 * dispatch gating for bound boards. Needs BOTH the resolver and the
 * single-business flag, so a shared deployment that only turned on the resolver
 * changes nothing, and with either off no binding column is read by these paths.
 */
export function runtimeBindingPilotEnabled(): boolean {
  return runtimeBindingResolverEnabled() && runtimeBindingEnrollmentEnabled()
}
