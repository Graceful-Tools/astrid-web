# Astrid Documentation

This directory contains the active technical documentation for Astrid. Historical
snapshots live under `archive/` and are not current operating instructions.

## Authoritative documentation owners

Each mutable domain has one owner. Other active documents should link to that owner
instead of restating values, commands, or policy.

| Domain | Authoritative owner | Scope |
|---|---|---|
| Architecture | [Architecture](./ARCHITECTURE.md) | Current system boundaries and runtime design; deployment options |
| Platform assessment (2026-11) | [PLATFORM_ASSESSMENT_2026-11](./architecture/PLATFORM_ASSESSMENT_2026-11.md) | Historical 2026-11-01 findings with current-status pass dated 2026-11-08 |
| Local operations | [CLI operations](./CLI_OPERATIONS.md) | Deploy, quality-gate, OAuth, and task-management commands |
| API contracts | [API contract](./API_CONTRACT.md) | Stable external and mobile wire contract |
| Testing | [Testing strategy](./context/testing.md) | Test tiers, route-test harness, naming, ratchets |
| Security | [Security policy](../SECURITY.md) | Reporting policy and repository-wide security requirements |
| Product behavior | [Product contract](./PRODUCT_CONTRACT.md) | Cross-platform permissions, behavior, and shared copy |
| Asking a person to choose | [Decisions and trade-off grids](./DECISIONS.md) | The Decision card and rated-grid formats, for users and agents |
| Agent integrations | [Agent integration support matrix](./AGENT_INTEGRATION_SUPPORT_MATRIX.md) | Verified harness, transport, task lifecycle, and response-channel support |
| White-label configuration | [Whitelabeling Guide](./WHITELABELING.md) | Brand configuration and white-label behavior; hosting and deployment details are owned by the self-hosting and Azure guides |

`package.json`, workflow files, Prisma schema, and code remain the executable sources
of truth. Documentation checks validate links, canonical headings, index ownership,
and stack versions with `npm run check:docs`.

## 📚 Documentation Index

### 🏗️ Core Architecture
- **[Architecture Overview](./ARCHITECTURE.md)** - System architecture and design patterns
- **[Platform Assessment, November 2026](./architecture/PLATFORM_ASSESSMENT_2026-11.md)** - Scale blockers, core hot spots, and the Azure white-label gap list, with the tasks filed from it
- **[Authentication System](./AUTHENTICATION.md)** - Authentication implementation and security
- **[Offline Mode](./OFFLINE_MODE.md)** - Offline-first architecture with IndexedDB and background sync
- **[Agent Architecture Simplification](./AGENT_ARCHITECTURE_SIMPLIFICATION.md)** - Simplified AI agent system (tools-based, multi-provider)
- **[Agent Polling Mode](./AGENT_POLLING_MODE.md)** - Let a user's own harness (Claude Code, Codex, Copilot, Gemini) work the agent's queue on a loop instead of Astrid calling a provider API
- **[Retiring the core-rules TypeScript fallbacks](./architecture/CORE_RULES_FALLBACK_RETIREMENT.md)** - AWTD-1591: how the core/TypeScript comparison is sampled, how to read `/api/health`, and the dated checklist for each fallback
- **[Moving from Prisma 7 to Prisma 8](./architecture/PRISMA_8_MIGRATION.md)** - ADEV-1411: what a trial on our schema showed, the decisions, the rules while both versions run, and the ten steps
- **[Business Runtime Binding: partner and agent guide](./architecture/RUNTIME_BINDING_PARTNER_GUIDE.md)** - ⭐ AWTD-1671: start here. Built and parked (inert behind two flags); file map, enrollment, denial reasons, gaps before activation
- **[Business Runtime Binding RFC](./architecture/BUSINESS_RUNTIME_BINDING_RFC.md)** - AWTD-1564 design (phases 1–5 built, inert): explicit admin-managed runtimes with additive personal compatibility, enrollment, scope, billing and rollback
- **[Event-driven wake for polling agents](./architecture/AGENT_EVENT_WAKE.md)** - AWTD-1556, implemented and inert until enrolled: an opt-in wake so a polling agent need not wait for its next poll; polling stays the reconciliation path
- **[Refactoring Priorities](./architecture/REFACTORING_PROPOSAL.md)** - Current refactoring direction; the 2024 proposal and its 2026 review are archived
- **[Date Handling Specification](./DATE_HANDLING_SPECIFICATION.md)** - Implemented: how task due dates, all-day tasks and time zones are stored and shown
- **[Performance budgets](./PERFORMANCE_BUDGETS.md)** - Release-gate budgets for the task and list paths used by web and incremental sync

### 🎨 Whitelabeling
- **[Whitelabeling Guide](./WHITELABELING.md)** - ⭐ Deploy under a different brand, with a different set of back-end services, entirely through configuration: a brand profile mounted at runtime or built in
- **[White-label launch checklist](./deployment/WHITE_LABEL_LAUNCH_CHECKLIST.md)** - Operator launch steps, required versus optional setup, and post-deploy probes
- **[White-label security and data flow](./deployment/WHITE_LABEL_SECURITY_DATA_FLOW.md)** - Deployment boundary, data locations, third-party flows, session/secrets handling, and retention questions
- **[White-label backup and disaster recovery](./deployment/WHITE_LABEL_BACKUP_DR.md)** - Backup inventory and isolated restore-drill template; RPO/RTO remain decisions
- **[White-label version compatibility](./deployment/WHITE_LABEL_COMPATIBILITY.md)** - Record web image, native client builds, and `astrid-core` revisions tested together
- **[White-label support and SLO worksheet](./deployment/WHITE_LABEL_SUPPORT_SLO.md)** - Operator template with no invented service or support commitments
- **[Brand Profiles](../brands/README.md)** - Per-partner profiles and the brand-matrix tests
- **[Self-hosting](./deployment/SELF_HOSTING.md)** - Run it on your own infrastructure with no Vercel, Neon or Upstash account: Docker image, compose stack, storage drivers, cron runner
- **[Azure](./deployment/AZURE.md)** - The same image on Azure Container Apps: Bicep template (Postgres Flexible Server, Cache for Redis, Blob, Key Vault), Entra ID sign-in, custom domain, upgrades and restore
- **[GitHub Copilot against a self-hosted instance](./deployment/COPILOT_SELF_HOSTED.md)** - Enable Copilot and MCP, mint the Copilot-bound token, repository secrets, the generated Copilot CLI workflow, the cloud agent's firewall, and what is untested
- **[Lanes: GitHub App and Marketplace listing](./deployment/LANES_GITHUB_MARKETPLACE.md)** - Draft registration values and listing copy for the GitHub Projects partner brand (not yet registered or published)

### 🚀 Setup & Deployment
- **[Auth Setup](./setup/AUTH_SETUP.md)** - Authentication configuration
- **[Database Setup](./setup/DATABASE_SETUP.md)** - Database configuration and migrations
- **[Email Setup](./setup/EMAIL_SETUP.md)** - Email service configuration and overview
- **[Cloudflare Email Setup](./setup/CLOUDFLARE_EMAIL_SETUP.md)** - Complete Cloudflare email routing setup
- **[Cloudflare Email Quickstart](./setup/CLOUDFLARE_EMAIL_QUICKSTART.md)** - Quick reference for Cloudflare email
- **[Cloudflare + Resend Status](./setup/CLOUDFLARE_RESEND_STATUS.md)** - Current email system status and SPF configuration
- **[Cloudflare Proxy](./setup/CLOUDFLARE_PROXY.md)** - Which hosts are proxied, why, the dashboard checklist, and how to roll back
- **[Vercel Setup](./setup/VERCEL_SETUP.md)** - Deployment to Vercel
- **[Deployment Guide](./setup/DEPLOYMENT_GUIDE.md)** - General deployment instructions
- **[Vercel deployment via GitHub Actions](./deployment/VERCEL_GITHUB_ACTIONS.md)** - Why and how production and preview deploys run from Actions rather than Vercel's Git integration
- **[MCP OAuth Setup](./setup/MCP_OAUTH_SETUP.md)** - Connect Claude Desktop, ChatGPT and other assistants to Astrid's MCP server with OAuth
- **[ChatGPT Actions](./setup/CHATGPT_INTEGRATION.md)** - Let a custom GPT read, create and complete tasks through the OAuth API
- **[Astrid workflow for a development project](./setup/ASTRID_WORKFLOW_SETUP.md)** - Integrate Astrid task management with AI coding agents in your own repository

### 🤖 AI Agents & Automation
- **[AI Workflow Review](./AI_WORKFLOW_REVIEW.md)** - Recommended paved paths for Claude Code, GitHub Copilot, Codex, server-run agents, and Custom Agents
- **[AI Workflow Implementation Handoff](./AI_WORKFLOW_HANDOFF.md)** - Branches, review status, unresolved findings, and continuation order for the seven-phase implementation
- **[CLAUDE.md](../CLAUDE.md)** - ⭐ **Essential**: Claude Code operational context (root)
- **[CODEX.md](../CODEX.md)** - OpenAI Codex operational context (root)
- **[ASTRID.md Template](./templates/ASTRID.md)** - ⭐ **Essential**: Configure AI agent behavior for your project
- **[Fixall Queue Workflow](./FIXALL_WORKFLOW.md)** - the canonical autonomous agent queue loop; the user-facing connect flow is `/docs/loops` in the app
- **[Fixall on the Web Board](./FIXALL_WEB.md)** - the web board's specifics (deploy rule, done, claim, gates), read by every harness
- **[Agent Fleet](./AGENT_FLEET.md)** - which machine and harness runs what, and why agents never hold production keys
- **[Agent Task Claim API](./AGENT_CLAIM_API.md)** - atomic claim, resume, release and heartbeat on every board; a claim holds a 15-minute lease
- **[Stuck task escalation](./specs/STUCK_TASK_ESCALATION.md)** - a task that keeps failing moves to the Inbox, assigned to a person, and the card says why
- **[List descriptions as agent instructions](./LIST_DESCRIPTION_AS_AGENT_INSTRUCTIONS.md)** - a list's description is the instruction file every agent on it reads; project goals and guardrails sit beside it
- **[GitHub Copilot SDK integration](./COPILOT_SDK_INTEGRATION_PLAN.md)** - plan: the SDK in the agent runner, and server-run Copilot behind a hosted gateway
- **[Copilot Local](./COPILOT_LOCAL_PLAN.md)** - for later (December): Copilot working tasks on your own Mac or Windows PC as a `copilot-local@` agent, through the Rust SDK
- **[SDK channel restart recovery](./SDK_CHANNEL_RECOVERY.md)** - AWTD-1565: opt-in session recovery for SDK channels after a restart
- **[Agent integration benchmark](./benchmarks/AGENT_INTEGRATION.md)** - AWTD-1551: what Astrid adds to an agent run versus Claude Code or Codex directly, measured. First results: [AGENT_INTEGRATION_RESULTS.md](./benchmarks/AGENT_INTEGRATION_RESULTS.md)
- **[Testing the GitHub coding agent locally](./guides/testing-github-agent-locally.md)** - run the GitHub agent workflow on your machine
- **[Recurring reviews](./RECURRING_REVIEWS.md)** - the repeating review tasks: which question each owns, their prompts, and the protocol they share
- **[Weekly deep review](./WEEKLY_DEEP_REVIEW.md)** - the weekly eight-lens review over astrid-web and astrid-ios
- **[Legacy AI agent setup (archived)](./archive/ai-agents/README.md)** - superseded GitHub-App walkthrough, kept for history

### 🧪 Testing & Quality
- **[MCP Testing Guide](./testing/MCP_TESTING_GUIDE.md)** - Complete MCP (Model Context Protocol) testing
- **[E2E Testing Quickstart](./testing/E2E_QUICKSTART.md)** - Quick reference for end-to-end testing
- **[Playwright Setup](./testing/PLAYWRIGHT_SETUP.md)** - Playwright installation and configuration
- **[Playwright Auth Guide](./testing/PLAYWRIGHT_AUTH_GUIDE.md)** - Authentication testing with Playwright
- **[MCP Servers](../mcp/README.md)** - Standalone MCP server implementations and build scripts
- **[Development Guidelines](./guides/development-guidelines.md)** - Code quality and development standards
- **[Code reuse and cross-platform consistency](./CODE_REUSE_AND_CONSISTENCY.md)** - ⭐ the reuse contract behind `npm run check:reuse`: permission helpers, i18n keys, shared components
- **[Predeploy testing and quality gates](./guides/PREDEPLOY_TESTING.md)** - what `npm run predeploy` runs and how to read it; commands are owned by CLI operations §4
- **[Parallel development with worktrees](./guides/PARALLEL_DEVELOPMENT.md)** - work several tasks at once, one git worktree each

### 🏛️ System Context
- **[Stack Overview](./context/stack.md)** - Technology stack and dependencies
- **[Active Script Inventory](./SCRIPT_INVENTORY.md)** - Reproducible ownership/caller classification for top-level scripts
- **[Conventions](./context/conventions.md)** - Code and naming conventions
- **[Quick Reference](./context/quick-reference.md)** - Common commands and patterns
- **[API contract notes](./context/api_contracts.md)** - Pointer notes; the contract itself is [API_CONTRACT.md](./API_CONTRACT.md)
- **[Testing Strategy](./context/testing.md)** - Testing approach and tools
- **[Task Defaults System](./context/task-defaults-system.md)** - Task default values and behavior

### 🧭 Product Specs
- **[Project Mode](./product/PROJECT_MODE.md)** - Scope, gating and the rules every Project Mode change must satisfy
- **[Project Status Board](./product/project-status-board.md)** - Board behavior (columns, drag, statuses)
- **[Spec: Task Blocking Dependencies](./specs/TASK_BLOCKING_DEPENDENCIES.md)** - Implemented (AWTD-1002): "waiting on tasks", and why the Waiting→Ready rule has exactly one implementation
- **[Spec: prod Pointers for Dependency Repos](./specs/PROD_POINTERS_FOR_DEPENDENCIES.md)** - Decided (AWTD-1015): astrid-core and other non-deploying repos get `<app>-prod` branches and `<app>-v<version>` tags, moved by the consuming app's release
- **[Spec: GitHub Projects White Label](./specs/GITHUB_PROJECTS_WHITELABEL.md)** - Proposal, decisions made (not implemented): Astrid as a multi-org white-label client for GitHub Projects v2 — write-path consolidation, login-provider registry, one GitHub App, GitHub-authoritative replica; lists five verified defects to fix first
- **[Spec: Task Identifiers](./specs/TASK_IDENTIFIERS.md)** - Decided (AWTD-1010): short ids like `AWTD-1007` / `#1007` — uniqueness across astrid.cc, typing, visibility, where each client shows them
- **[Spec: Goals, Guardrails and Signals](./specs/GOALS_GUARDRAILS_SIGNALS.md)** - Implemented behind the `goal_signals` flag (ADEV-269): task and list links to goals, measures read from outside metric sources, experiments and verification, impact and risk estimates, the trade-off policy and its sort, the Pending results lane; three open HTTP contracts
- **[Spec: team agents](./specs/TEAM_AGENTS.md)** - Gap analysis and proposal (ADEV-1373): several people's own agents on one list, and a partner's own agent behind Messages
- **[Spec: The Messages runner lifecycle](./specs/MESSAGES_RUNNER_LIFECYCLE.md)** - In force (ADEV-1474): what a person's own computer and a deployment's service both promise about claiming, renewing, releasing and answering a message, and the differences that are meant
- **[Spec: Agents & Connections](./specs/AGENTS_AND_CONNECTIONS.md)** - Decided, not implemented (ADEV-412 to ADEV-418): one settings page replacing AI Agents and Connections, an agent is a mailbox plus one connection, two directions (can access Astrid / Astrid can access), one catalog driving setup flows and per-tool docs
- **[Spec: The project view](./specs/PROJECT_VIEW.md)** - Decided, not built (2026-12-08): a project opens like a list of its lists' tasks, in list or board view, with lanes as "sorted by List"
- **[Spec: Project membership](./specs/PROJECT_MEMBERSHIP.md)** - Decided, not built (ADEV-1578): people in a project are on every list in it, a list can have extra people of its own, and the access test matrix every client is held to
- **[Spec: List settings, goals and guardrails](./specs/PROJECT_SETTINGS.md)** - ADEV-474 (supersedes the 2026-11-28 project settings spec): list settings has four tabs (Membership, Insights, Agents with goals inside, Admin with statuses inside), plus what a goal and a guardrail are and the autonomy presets; ADEV-477 deletes the project settings screen, leaving a small group dialog (name, colour, lists, delete)
- **[Task Cost Intelligence](./product/TASK_COST_INTELLIGENCE.md)** - Phases 0–1 built behind the `task_cost` flag (schema, `POST /api/v1/tasks/:id/cost`); estimates, rollups and UI not built
- **[Astrid vs Linear](./product/ASTRID_VS_LINEAR.md)** - Comparison of 2026-12-08: features, strengths and weaknesses on both sides, and what to build next

### 🎨 UI & Design
- **[Spec: The Astrid Design System](./specs/DESIGN_SYSTEM.md)** - Decided, partly built: one token source in astrid-core with iOS and Mac as the reference, generated per platform; themes as data; component specs; what a platform may do differently
- **[Spec: Shared patterns](./specs/SHARED_PATTERNS.md)** - Why the same fix was made on each surface in turn, the model (core decides what a pattern shows and does, each client builds it once), and the numbered register of what already follows it and what changes (ADEV-942)
- **[Design audit, November 2026](./specs/DESIGN_AUDIT_2026-11.md)** - Hand-written colours, sizes, durations and JSX copy on web: before and after counts, what is left and why, ranked follow-ups (AWTD-1575)
- **[Design tokens (vendored)](../packages/astrid-design/README.md)** - astrid-core's generated tokens at a pinned revision; never edited here
- **[Layout System](./LAYOUT_SYSTEM.md)** - ⚠️ **Critical**: Mobile vs Column Layout distinction, responsive breakpoints

### 💬 Chat & Messaging
- **[iOS Chat API Spec](./ios/IOS_CHAT_API_SPEC.md)** - Full chat API integration spec for iOS (channels, messages, attachments, typing indicators)
- **[API Contract](./API_CONTRACT.md)** - Authoritative mobile/external API contract, including chat endpoints and SSE events

### 📱 Related: iOS App
The native iOS app is maintained in a separate repository:
- **Repository:** https://github.com/Graceful-Tools/astrid-ios
- **iOS Documentation:** See the iOS repository for development guides and architecture

### 🔒 Security & Files
- **[Security Policy](../SECURITY.md)** - Vulnerability reporting and engineering requirements
- **[Authentication System](./AUTHENTICATION.md)** - Authentication-specific implementation details
- **[Spec: Encrypting Contact Emails](./specs/ENCRYPT_CONTACT_EMAILS.md)** - Proposal (not implemented): what encrypting `AddressBookContact.email` would cost, and why search is the deciding constraint
- **[Secure file upload examples](./examples/SECURE_UPLOAD_EXAMPLE.md)** - Client and server examples for the secure upload path

### 🤖 AI Prompts
- **[Planning Mode](./prompts/01-plan.md)** - AI planning prompts
- **[Multi-file Refactor](./prompts/02-multi-file-refactor.md)** - Large refactoring prompts
- **[Reviewer Mode](./prompts/03-reviewer-mode.md)** - Code review prompts
- **[PR Author](./prompts/04-pr-author.md)** - Pull request creation prompts
- **[Bug Hunt](./prompts/05-bug-hunt.md)** - Bug finding and fixing prompts

### 🔧 Fixes & Troubleshooting
- **[Cloud AI workflow fixes](./fixes/README.md)** - Index of the fixes that made the cloud coding workflow reliable
- **[iOS Timezone Date Handling Fix](./fixes/IOS_TIMEZONE_DATE_HANDLING_FIX.md)** - ⚠️ **Critical**: API date/time handling patterns for mobile clients
- **[Insecure Connection Warnings Fix](./fixes/INSECURE-CONNECTION-WARNINGS-FIX.md)** - Resolving HTTPS connection warnings
- **[Local Testing Guide](./fixes/LOCAL_TESTING_GUIDE.md)** - Guide for testing locally
- **[Dev Server 500s: Corrupt `.next` Cache](./fixes/DEV_SERVER_500_CORRUPT_NEXT_CACHE.md)** - Why every `npm run dev` route can 500 while the build stays green
- **[AI Agent Consolidation Analysis](./fixes/AI_AGENT_CONSOLIDATION_ANALYSIS.md)** - Analysis of AI agent system

### 📦 Archive
The `archive/` directory contains historical documentation preserved for reference:
- **Implementation Summaries** (`archive/implementations/`)
  - OAuth implementation phases (Phase 1, Phases 2 & 3)
  - Repository access and workflow fixes (2024-09/10)
  - Connection and webhook payload fixes
  - SSE consolidation and retry logic
  - Playwright integration and migration details
  - Admin member migration and datetime refactor
  - iOS OAuth and API v1 migration
  - MCP to API migration plans
- **Analysis Documents** (`archive/analysis/`)
  - Cloud workflow analysis and comparisons
  - Historical architectural decisions
- **Completed Migrations** (`archive/completed-migrations/`)
  - Secure file migration
  - AI agent schema proposals and migration plans
  - Astrid.md production checklist
- **Legacy Documentation**
  - Migration guides and safety reports
  - Old optimization trackers
  - Previous system designs

## 🎯 Quick Start

### For Developers
1. Start with [Architecture Overview](./ARCHITECTURE.md)
2. Follow [Setup & Deployment](#-setup--deployment) guides
3. Review [Development Guidelines](./guides/development-guidelines.md)

### For AI Agent Setup
1. Open `/docs/loops` in the app (or Settings -> AI Agents) and follow the connect -> install -> schedule -> test recipe for your harness
2. Read [Fixall Queue Workflow](./FIXALL_WORKFLOW.md) for the full queue contract
3. Review and revoke anything that can act as your account under Settings -> Connections (`GET/DELETE /api/v1/users/me/connections`, see [API contract](./API_CONTRACT.md))

### For Testing MCP Integration
1. Review [MCP Testing Guide](./testing/MCP_TESTING_GUIDE.md)
2. Test with the interactive web UI at `/settings/mcp-testing`

*For questions or documentation updates, please create an issue or reach out to the development team.*