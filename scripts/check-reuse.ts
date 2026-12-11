#!/usr/bin/env tsx
/**
 * check:reuse — reuse-first backlog reporter.
 *
 * Reports where the codebase inlines logic that has a canonical home, so drift
 * is visible instead of silent. See docs/CODE_REUSE_AND_CONSISTENCY.md.
 *
 * The backlog is CLEARED (task e2803305 / 5fac84e8): `npm run check:reuse` now
 * runs --strict and exits non-zero on any violation, and the ESLint
 * no-restricted-syntax rules are at "error". Use `npm run check:reuse:warn` for
 * the old non-blocking view. Historical note: this began as WARN mode while the
 * backlog was worked down; --strict was wired in per-category as each backlog is
 * cleared (Phase 1+).
 *
 * The authoritative machine-enforced version is the ESLint `no-restricted-syntax`
 * block in eslint.config.mjs; this script is the human-readable rollup.
 */
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"

interface Rule {
  id: string
  description: string
  fix: string
  // grep ERE pattern
  pattern: string
  // directories to search
  globs: string[]
  // basenames exempted (canonical homes)
  exclude: string[]
  // directory names exempted anywhere in the tree
  excludeDirs?: string[]
  // optional ERE applied to whole grep output lines; matches are dropped
  reject?: string
  /**
   * Scan every text file, not only *.ts / *.tsx. For public/, which is served
   * as-is: HTML, JS and extensionless files like apple-app-site-association.
   */
  allFiles?: boolean
  /**
   * Reported but never blocking, even under --strict.
   *
   * For a backlog too large to clear in one change: the rule goes in first so
   * new violations are visible from the day it lands, and flips to blocking
   * when the existing debt is gone. A rule that blocks on arrival just gets
   * --no-verify'd around, and then nobody reads it.
   */
  warnOnly?: boolean
}

/**
 * Every source root the running app is built from.
 *
 * Rules used to scan components/hooks/app/lib only, so mcp/, services/,
 * packages/, middleware.ts and instrumentation.ts were invisible and the gate
 * was green while leaks sat in them (task bc27c00a).
 * docs/WHITELABELING.md:288: a gate that is green for the wrong reason is worse
 * than no gate.
 *
 * scripts/, tests/ and tools/ are deliberately absent — they are reported
 * separately and never block, since a one-off migration script hardcoding a
 * colour is not the same defect as a component doing it.
 */
const ALL_ROOTS = [
  "components",
  "hooks",
  "app",
  "lib",
  "contexts",
  "mcp",
  "services",
  "packages",
  "pages",
  "types",
  "styles",
  "middleware.ts",
  "instrumentation.ts",
]

/** Roots that render UI. A JSX rule has nothing to say about mcp/ or prisma/. */
const UI_ROOTS = ["components", "hooks", "app", "contexts", "pages"]

const RULES: Rule[] = [
  {
    id: "inline-admin-check",
    description: "Inline admin check (list.admins.some(...))",
    fix: "Use lib/list-permissions.ts / lib/list-member-utils.ts (isListAdminOrOwner, canUserManageList) or a canEdit* value already in scope.",
    pattern: String.raw`admins(\?)?\.some\(`,
    globs: UI_ROOTS,
    exclude: [],
  },
  {
    id: "inline-owner-check",
    description: "Inline owner check (list.ownerId === user.id)",
    fix: "Use lib/list-permissions.ts / lib/list-member-utils.ts or a canEdit* value already in scope.",
    pattern: String.raw`ownerId[[:space:]]*===|===[[:space:]]*[A-Za-z0-9_.?]*\.ownerId`,
    globs: UI_ROOTS,
    exclude: [],
  },
  {
    id: "hardcoded-add-task-copy",
    description: "Hardcoded add-task placeholder/copy",
    fix: "Use an i18n key (e.g. t('tasks.addTaskPlaceholder')) from lib/i18n/locales/*.json.",
    pattern: String.raw`(placeholder|Text)[[:space:]]*[:=].{0,20}[Aa]dd (a )?task|Quick add`,
    globs: UI_ROOTS,
    // No exemptions: every add-task input now reads its placeholder from
    // tasks.addTaskPlaceholder / tasks.addTaskToList (task 5fac84e8).
    // quick-task-create.tsx was dead code and has been deleted.
    exclude: [],
  },
  {
    id: "hardcoded-brand-literal",
    description: "Hardcoded brand literal (\"Astrid\" / astrid.cc / Graceful Tools) in UI code",
    fix: "Use lib/brand/config.ts — BRAND.appName, BRAND.domain, BRAND.agentEmailDomain, BRAND.supportEmail, BRAND.inboundTaskEmail, BRAND.operatorName — or an i18n key with an {appName} token.",
    // Word-boundary "Astrid" so identifiers (AstridEmptyState, astridPhrase) and the
    // `astrid-signed` wire value are not flagged; plus the bare domain. Task 97208a72.
    //
    // Also brand-named ASSET paths ("/images/astrid-character.png"). Those slipped
    // through the first pass: lowercase and hyphenated, so neither of the patterns above
    // matched, and the Acme preview shipped an Astrid logo on its sign-in page.
    // Also the lowercase wordmark as JSX text (`>astrid<`) and slogan copy. The main
    // pattern is case-sensitive on purpose — otherwise AstridEmptyState, astridPhrase
    // and the astrid-signed wire value would all trip it — which is exactly why
    // `<h1>astrid</h1>` survived every earlier sweep and shipped on the Acme sign-in
    // page. Matching it as a standalone JSX text node keeps identifiers exempt.
    //
    // Also the operator: "Graceful Tools" and gracefultools.com (AWTD-1584). Every legal
    // page named Graceful Tools LLC as the operator on every deployment, and none of the
    // patterns above could see it. BRAND.operatorName is its home. The npm scope
    // `@gracefultools/` is a published package identity (see excludeDirs below) and has
    // no `.com`, so it does not match.
    pattern: String.raw`\bAstrid\b|astrid\.cc|/[a-z/]*astrid-[a-z0-9-]*\.(png|jpg|jpeg|svg|webp|ico)|>[[:space:]]*astrid[[:space:]]*<|Get it done!|Graceful Tools|gracefultools\.com`,
    globs: ALL_ROOTS,
    // Canonical homes and frozen wire values only:
    //   config.ts / capabilities.ts / agent-emails.ts — where the brand is defined
    //   i18n-values.ts                                — documents the message tokens
    //   protocol-headers.ts / webhook-signature.ts    — published header names that
    //     subscribers verify by exact string; renaming them breaks live integrations
    //   apple-identity.ts                             — Apple bundle identifiers
    //   apple-app-site-association.ts                 — Astrid's default Apple app ids
    exclude: [
      "apple-app-site-association.ts",
      "config.ts",
      "capabilities.ts",
      "agent-emails.ts",
      "i18n-values.ts",
      "protocol-headers.ts",
      "webhook-signature.ts",
      "apple-identity.ts",
    ],
    // Two separately PUBLISHED npm packages whose names, plugin ids and
    // documented identity are the brand: @gracefultools/astrid-sdk and the
    // openclaw-astrid-channel plugin. Renaming them breaks every consumer's
    // `npm install` and every OpenClaw gateway config that names the channel —
    // the same frozen-by-published-contract reasoning as `name_for_model` in
    // docs/WHITELABELING.md §7. Their BEHAVIOUR was de-branded in task
    // 979e1325 (base URLs and agent addresses follow the configured
    // deployment); it is only the package identity that is fixed.
    excludeDirs: ["astrid-sdk", "openclaw-astrid-channel"],
    // Comments are internal prose, deliberately left alone — renaming them is churn
    // with no whitelabel benefit. Covers //, /* */, and JSX {/* */}.
    // Comments are internal prose. Also dropped: lines naming the FROZEN wire
    // values (`X-Astrid-*` headers, the `astrid_` token prefix), which
    // subscribers and stored tokens match on by exact string — WHITELABELING §7.
    reject: String.raw`:[0-9]+:[[:space:]]*(//|\*|/\*|\{/\*)|X-Astrid-|astrid_`,
  },
  {
    id: "public-brand-literal",
    description: "Brand literal or Apple app id in a file public/ serves to every deployment",
    fix: "Serve it from a route built from lib/brand/config.ts (see app/.well-known/apple-app-site-association/route.ts), or move a dev helper out of public/ into tools/.",
    // public/ is served verbatim on every domain, so nothing in it can follow the
    // brand. It was outside every check, and shipped Astrid's app ids and helper
    // pages to partner deployments (AWTD-1281).
    //
    // public/sw.js passes on purpose: `astrid-*` cache names and `AstridOfflineDB`
    // are storage keys users never see, and renaming them orphans every installed
    // client's offline cache. The patterns are case- and boundary-sensitive so
    // those identifiers do not match.
    pattern: String.raw`\bAstrid\b|astrid\.cc|Graceful-Tools-Inc\.`,
    globs: ["public"],
    exclude: [],
    allFiles: true,
  },
  {
    id: "hardcoded-jsx-copy",
    description: "User-visible string written inline in JSX instead of an i18n key",
    fix: "Use an i18n key: const t = useTranslations('…') and t('someKey'), with the string added to lib/i18n/locales/*.json (all locales — npm run check:i18n enforces parity).",
    // Two shapes, both of which reach the user's eyes:
    //   1. a literal placeholder / title / aria-label prop
    //   2. a JSX text node of two or more words starting with a capital
    // Translated copy comes through {t('…')}, so it is a brace expression and
    // matches neither.
    pattern: String.raw`(placeholder|aria-label|title)="[A-Za-z][^"{}]{4,}"|>[[:space:]]*[A-Z][a-z]+[[:space:]]+[A-Za-z][[:space:]a-zA-Z]*[[:space:]]*<`,
    globs: UI_ROOTS,
    exclude: [],
    // Comments, and imports/paths that merely contain a quoted word.
    reject: String.raw`:[0-9]+:[[:space:]]*(//|\*|/\*|\{/\*)|import[[:space:]]`,
    // WARN ONLY. ~200 literals predate this rule (task d818849d); converting
    // them all is a mechanical sweep of its own, and each converted string
    // needs eleven translations. Blocking today would only teach people to
    // skip the gate.
    warnOnly: true,
  },
  {
    id: "hardcoded-hex-colour",
    description: "Hardcoded hex colour outside the brand colour modules",
    fix: "Import from lib/brand/colors.ts — DEFAULT_LIST_COLOR, LIST_COLOR_PALETTE, CHART_SERIES_COLORS, DANGER_COLOR — or BRAND.accentColor. Stylesheets read var(--brand-accent), published by the layout.",
    // Six-digit hex only. Three-digit (#fff) and the neutral greys that make up
    // most of the design system are left alone; this is about BRAND colour
    // leaking, not about banning colour literals. Task 518ec534 cleared the
    // tree of #3b82f6; this keeps it clear.
    pattern: String.raw`#3[bB]82[fF]6`,
    globs: [...ALL_ROOTS, "prisma"],
    // The two files that are ALLOWED to name a colour.
    exclude: ["config.ts", "colors.ts"],
    reject: String.raw`:[0-9]+:[[:space:]]*(//|\*|/\*|\{/\*)`,
  },
  {
    id: "hardcoded-identity",
    description: "Hardcoded personal address or production UUID in runtime code",
    fix: "Read it from the environment (see lib/admin-auth.ts, which was fixed this way in task 7610dd07) or from lib/brand/config.ts. A partner's deployment must not carry someone else's address or board id.",
    // Consumer mail domains and bare UUIDs. A UUID in runtime source is almost
    // always a production row id that a fork inherits and cannot change.
    pattern: String.raw`[A-Za-z0-9._%+-]+@(gmail|googlemail|outlook|hotmail|yahoo|icloud|me)\.com|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`,
    globs: ALL_ROOTS,
    // The one canonical home for a default board id. FIXALL_CLAIM_BOARD_IDS is
    // a security allowlist that is now env-configurable; the literals there are
    // its documented fallback, kept because failing closed on a deploy-time env
    // var would silently stop every agent claiming work.
    exclude: ["fixall-claim.ts"],
    // Comments (including the ones documenting why an id is what it is), and
    // the UUID-shaped strings in type/format documentation. Also lib/brand/config.ts
    // itself: its DEFAULTS are Astrid's own values that every one is an env override
    // of (feedbackListId ← NEXT_PUBLIC_BRAND_FEEDBACK_LIST_ID), which is the home this
    // rule's fix sends people to. By path, so lib/i18n/config.ts is still scanned (AWTD-1458).
    reject: String.raw`^lib/brand/config\.ts:|:[0-9]+:[[:space:]]*(//|\*|/\*|\{/\*)`,
  },
  {
    id: "direct-prisma-client",
    description: "new PrismaClient() outside lib/prisma.ts",
    fix: "Import { prisma } from '@/lib/prisma'. A second client opens its own connection pool and bypasses the middleware registered there — including the AI-agent workflow hooks.",
    pattern: String.raw`new PrismaClient\(`,
    globs: ALL_ROOTS,
    // script-prisma.ts is the one constructor scripts/ uses (AWTD-1393).
    exclude: ["prisma.ts", "script-prisma.ts"],
    reject: String.raw`:[0-9]+:[[:space:]]*(//|\*|/\*|\{/\*)`,
  },
]

const strict = process.argv.includes("--strict") || process.env.CHECK_REUSE_STRICT === "1"
const json = process.argv.includes("--json")

/**
 * Directory to scan. Defaults to the repo, but a test points it at a fixture
 * tree with deliberately planted violations — the only way to prove a rule
 * FIRES. A green run over a clean repo proves nothing: this script once had a
 * rule whose pattern contained a double quote, which ended the shell argument
 * early and matched nothing, reporting a confident zero (task d818849d).
 */
const rootIndex = process.argv.indexOf("--root")
const root = rootIndex >= 0 ? process.argv[rootIndex + 1] : process.cwd()

function search(rule: Rule): string[] {
  // Only scan globs that exist — the roots differ between the repo and a
  // fixture tree, and grep exits non-zero on a missing path.
  const present = rule.globs.filter((g) => existsSync(join(root, g)))
  if (present.length === 0) return []
  const excludeArgs = [
    // Installed dependencies are not our code and git ignores them; a nested
    // packages/*/node_modules once turned this gate red (AWTD-1495).
    "--exclude-dir=node_modules",
    ...rule.exclude.map((e) => `--exclude=${e}`),
    ...(rule.excludeDirs ?? []).map((d) => `--exclude-dir=${d}`),
  ]
  // -I skips binaries, which an all-files scan of public/ is mostly made of.
  const fileArgs = rule.allFiles ? ["-I"] : ["--include=*.ts", "--include=*.tsx"]
  // POSIX grep (always on PATH, unlike rg). -r recursive, -E ERE, -n line #s.
  //
  // Spawned with an argv and NO shell. Two silent zeros came from the shell:
  // a pattern with a double quote once ended its argument early and matched
  // nothing (task d818849d), and on Windows execSync's shell is cmd.exe, which
  // cannot parse `{ …; } || true` at all — every rule "found nothing" and the
  // gate passed on every Windows machine (ADEV-816, task ff990d64). An argv has
  // no quoting to get wrong on any platform.
  //
  // The patterns go through a FILE (-f), not the argv: Git for Windows' grep is
  // an MSYS program that re-parses its command line and eats backslashes, so
  // `admins(\?)?\.some\(` arrived as `admins(?)?.some(` — a syntax error — and
  // every other `\.` quietly widened to "any character".
  const lines = grep([
    "-rEn",
    ...fileArgs,
    "--exclude=*.test.*",
    "--exclude=*.spec.*",
    ...excludeArgs,
    "-f",
    patternFile(rule.pattern),
    ...present,
  ])
  // Drop lines the rule considers out of scope (e.g. comments) before counting.
  return rule.reject ? grep(["-Ev", "-f", patternFile(rule.reject)], lines.join("\n") + "\n") : lines
}

const patternDir = mkdtempSync(join(tmpdir(), "check-reuse-"))
process.on("exit", () => rmSync(patternDir, { recursive: true, force: true }))
let patternCount = 0

/** Write one ERE to its own file, for `grep -f`. */
function patternFile(pattern: string): string {
  const file = join(patternDir, `${patternCount++}.ere`)
  writeFileSync(file, pattern + "\n")
  // Forward slashes, for the same MSYS argv parsing; Windows accepts them too.
  return file.split(sep).join("/")
}

/**
 * Run grep and return its matching lines. Exit 1 is grep's "no match"; anything
 * worse — grep missing from PATH, a bad pattern — throws, because a scan that
 * could not run must never read as a scan that found nothing.
 */
function grep(args: string[], input?: string): string[] {
  if (input !== undefined && input.trim() === "") return []
  const result = spawnSync("grep", args, {
    encoding: "utf8",
    cwd: root,
    input,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error) {
    throw new Error(`check:reuse could not run grep (${result.error.message}); it needs POSIX grep on PATH`)
  }
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`check:reuse: grep exited ${result.status}: ${result.stderr.trim()}`)
  }
  return result.stdout.split(/\r?\n/).filter(Boolean)
}

let total = 0
let advisory = 0
const findings: Record<string, string[]> = {}
if (!json) console.log("\n🔁 check:reuse — reuse-first backlog (docs/CODE_REUSE_AND_CONSISTENCY.md)\n")

for (const rule of RULES) {
  const hits = search(rule)
  findings[rule.id] = hits
  if (rule.warnOnly) advisory += hits.length
  else total += hits.length
  if (json) continue
  const badge = hits.length === 0 ? "✅" : rule.warnOnly ? "📋" : "⚠️ "
  const suffix = rule.warnOnly ? " (advisory — not blocking)" : ""
  console.log(`${badge} [${rule.id}] ${rule.description}: ${hits.length}${suffix}`)
  if (hits.length > 0) {
    console.log(`     fix: ${rule.fix}`)
    for (const h of hits.slice(0, 8)) console.log(`       ${h}`)
    if (hits.length > 8) console.log(`       … and ${hits.length - 8} more`)
  }
  console.log("")
}

if (json) {
  console.log(JSON.stringify({ version: 1, findings }, null, 2))
  process.exit(total === 0 || !strict ? 0 : 1)
}

// Non-source roots, reported separately and never blocking. A one-off
// migration script hardcoding a colour is not the same defect as a component
// doing it, but it is still worth being able to see. Task bc27c00a asked for
// these to be a separate, non-strict report rather than folded into the gate.
const SUPPORT_ROOTS = ["scripts", "tools"]
let support = 0
for (const rule of RULES) {
  // An all-files rule is about what public/ serves; scripts/ and tools/ serve nothing.
  if (rule.warnOnly || rule.allFiles) continue
  // check-reuse.ts contains every pattern by definition; it is not a violation.
  const hits = search({
    ...rule,
    globs: SUPPORT_ROOTS,
    exclude: [...rule.exclude, "check-reuse.ts"],
  })
  if (hits.length === 0) continue
  if (support === 0) console.log("── support code (scripts/, tools/) — reported, never blocking ──")
  support += hits.length
  console.log(`📋 [${rule.id}] ${hits.length}`)
  for (const h of hits.slice(0, 5)) console.log(`       ${h}`)
  if (hits.length > 5) console.log(`       … and ${hits.length - 5} more`)
}
if (support > 0) console.log("")

console.log("──────────────────────────────────────────")
if (advisory > 0) {
  console.log(`📋 ${advisory} advisory finding(s) — reported, not blocking.`)
}
if (total === 0) {
  console.log("✅ No blocking reuse-first violations found.")
  process.exit(0)
}
console.log(`⚠️  ${total} reuse-first violation(s) — WARN mode (not blocking).`)
console.log("   Flip a category to blocking with --strict once its backlog is cleared.")
process.exit(strict ? 1 : 0)
