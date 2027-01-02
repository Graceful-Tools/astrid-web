# Changelog

All notable changes to Astrid will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Import tasks from a file.** Settings > Import tasks takes a CSV or a Linear export, shows what would be created, and imports it when you confirm. Importing the same file again adds nothing twice (ADEV-1733).
- **Messages on your own computer can use a Claude sign-in that lasts a year.** `astrid-agent chat --install --claude-token` asks for a token from `claude setup-token` and keeps it on that computer. Claude Code's own login stays the default (SDK 1.7.0, ADEV-1766).

### Fixed
- **An imported due date with no time could show a day early.** It now becomes an all-day task, over the API too (ADEV-1733).
- **A task in Pending results stayed there after its experiment passed.** It is now completed, with the comment and the goal measurement that go with it (ADEV-1774).

### Changed
- **Apple push is only for questions.** A branded iPhone, iPad or Mac app that registers for push now rings only when something is waiting on the person's answer. Comments, assignments, chat mentions, digests and due reminders no longer go to Apple devices. Browsers and Android are unchanged (ADEV-1734).

### Removed
- **The older MCP server that connected straight to the database** (`mcp/mcp-server-v2.ts`) and its test client. Nothing started it, and a client could not list its tools. If you wrote your own launcher for it, use `mcp/astrid-mcp-launch.js` or the hosted `/mcp` address instead (docs/setup/MCP_OAUTH_SETUP.md). Access tokens and `/api/mcp/operations` are unchanged (ADEV-1737).

### Security
- **A comment could be posted under another person's name over the MCP operations API.** `add_comment` on `/api/mcp/operations` saved the comment as whoever the request named in `aiAgentId`. It now follows the `/api/v1` rule: only an agent can be named, and an access token can name only the agent it is bound to. A token bound to an agent now always signs as that agent there (ADEV-1651).
- **An app connected with OAuth could go beyond its scopes over the MCP operations API.** `/api/mcp/operations` did not check them, so an app allowed only to read tasks could change lists, members and settings as the person who connected it. Each operation now needs the scope its `/api/v1` route asks for, and OAuth apps can no longer run the repository and deployment operations there. Sessions and access tokens are unchanged (ADEV-1627).

## [1.5.0] - 2026-12-29

Projects can say what they are for, a person's own agent now leaves a list when they do, and the published image runs on ARM as well as x86.
Upgrade: back up, pull `:1.5.0` and `:1.5.0-migrator`, run the migrator, roll the app (docs/deployment/SELF_HOSTING.md). Read **Upgrade notes** first.

### Upgrade notes

**Three access fixes, so upgrade soon**
- **Agents left behind on lists.** Until now, when a person was removed from a list, left it, or deleted their account, a custom agent they had registered stayed on the list and could still read it. From 1.5.0 the agent leaves with its owner, unless the owner still has a role on that list another way (ADEV-1374). The upgrade does **not** remove agents left behind earlier: count them with *Counting leftover agents* below, then remove them in each list's member settings.
- **Any list member could manage the list over the MCP operations API.** A plain member could add or remove people, make themselves an admin and change the list's settings through `/api/mcp/operations`. That now needs the owner or an admin, as everywhere else (ADEV-1402). Look over the admins of your sensitive lists after upgrading.
- **View-only people could change tasks over the same API.** Someone with a viewer's place on a list could edit, delete or attach files to its tasks through `/api/mcp/operations`. They are now refused. A caller there also can no longer choose whose AI key and GitHub connection a list's agents use (ADEV-1405).

**Going back to 1.4.0**
- The database allows it. All 27 migrations are additive: new tables, new columns that are empty or have a default, new indexes, new links between tables, and five new feature-flag rows. Nothing is dropped, renamed or rewritten, and CI runs 1.4.0 against the migrated database.
- Set `IMAGE_TAG=1.4.0`, pull, and start the app without the older migrator: `docker compose -f deploy/self-host/docker-compose.yml up -d --no-build --no-deps app cron worker`.
- 1.4.0 brings all three access problems back. It also ignores scopes on access tokens, so first revoke any token you limited with `ASTRID_TOKEN_SCOPE_ENFORCEMENT`. It does not know whom an agent takes work from either, so an agent set to "only me" can be given work by others again.

**To do by hand**
- One migration indexes the `Task` table and blocks writes to it while it builds. On a very large table, run the migrator at a quiet time.
- **Two new scheduled jobs**, `/api/cron/goal-signals-poll` and `/api/cron/results-settle`, run every 15 minutes. The compose `cron` service picks them up by itself. With your own scheduler, generate its entries again (`--print-crontab`). On Azure, redeploy the template.
- **If your own proxy sets a Content-Security-Policy**, its `script-src` must allow `'wasm-unsafe-eval'`. The browser now decides what a person may edit with a WebAssembly module, and without it the app is read-only with a notice. The app's own policy already allows it. If your proxy sets `Permissions-Policy`, allow `microphone=(self)` for spoken comments.
- **If you send email over SMTP**, check that `FROM_EMAIL` is one plain address, such as `tasks@example.com`. The mail library now refuses malformed addresses it used to repair.
- **Older browsers:** the styles now need Safari 16.4, Chrome 111 or Firefox 128, or later.

**Removed**
- The old MCP SSE transport: `POST /mcp/messages`, and the standalone MCP SSE server. An MCP client set to `"type": "sse"` changes to `"type": "http"` with the same `/mcp` URL.
- Copilot run by the server. A task that would have run that way now gets a comment saying to run `astrid-agent run --harness copilot` instead. Copilot through GitHub Actions or GitHub's cloud agent is unchanged (docs/deployment/COPILOT_SELF_HOSTED.md).

**Environment variables: removed.** Delete them; they do nothing.
- `ASTRID_MCP_AUTH_TOKEN`, `ASTRID_MCP_HTTP_AUTH_TOKEN`, `ASTRID_MCP_HTTP_PORT`, `ASTRID_MCP_SSE_PATH`, `ASTRID_MCP_POST_PATH`, `ASTRID_MCP_HEALTH_PATH`, `ASTRID_MCP_ALLOWED_HOSTS`, `ASTRID_MCP_ALLOWED_ORIGINS` and `ASTRID_MCP_ENABLE_DNS_PROTECTION`: settings of the removed SSE server.
- `ASTRID_AGENT_EXECUTION_MODE_SHADOW`: a measurement that has finished.

**Environment variables: changed**
- `NEXT_PUBLIC_ASTRID_CORE_RULES_BROWSER` is now on unless set to `off`, and `off` makes the app read-only. Remove it if you set it to `off`.
- `ASTRID_CORE_RULES` no longer affects list permissions. The server does not start without the rules module, which is in the image.
- `REDIS_URL` beside the Upstash REST settings now also allows instant updates. It must name the same database.

**Environment variables: new.** All are optional.
- Goal signals: `NEXT_PUBLIC_BRAND_ENABLE_GOAL_SIGNALS` (off unless `true`), `ASTRID_SIGNAL_SERVICES`, `ASTRID_SIGNALS_BUILTIN_ESTIMATOR`, `ASTRID_SIGNALS_ALLOW_CUSTOM_ENDPOINTS` (off unless `true`).
- Apple push to your own branded app: `APNS_KEY_P8`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID`. Set all four, or it stays off.
- Voice input: `ASTRID_SPEECH_MODEL`. Unless it is set, a partner brand offers no model and shows no microphone.
- Access tokens: `ASTRID_TOKEN_SCOPE_ENFORCEMENT` (`off`, `canary` or `on`; default `off`) and `ASTRID_TOKEN_SCOPE_ENFORCEMENT_USERS`.
- Agents: `ASTRID_AGENT_EXECUTION_MODE_HONOR_OFF`, `ASTRID_QUEUE_SPILL`, `ASTRID_STANDING_LIST_ID`, `ASTRID_STANDING_DAILY_CAP`.
- Messages answered by one service of yours: `ASTRID_MESSAGES_SERVICE_BINDING` (docs/WHITELABELING.md).
- Login records: `OAUTH_TOKEN_PRUNE`. Set to `delete`, the nightly job removes records that can no longer be used; unset, it only counts them.
- For Astrid's own operations, so leave them unset: `ASTRID_FLEET_HEARTBEAT_REPOSITORY`, `UITEST_MINT_SECRET` (unset keeps its route closed).

**Behaviour that changes without a setting**
- **A person's own agent takes work only from that person** on any list it joins from 1.5.0 on. List owners and admins get no exception: assigning to it answers 403 `AGENT_OWNER_ONLY`. On the web, its owner opens it to everyone who can edit the list under *Your agents* in the list's Membership settings ("Everyone on this list"). The API does the same: `PATCH /api/v1/custom-agents/agents/:id` with `{ "workFrom": { "<listId>": "everyoneOnList" } }`. Agents already on a list when you upgrade keep taking work from everyone there (ADEV-1378).
- Only its owner can add a person's own agent to a list, and anyone who can edit the list may add theirs. Before, it took a list admin.
- If a list's default assignee is an agent that takes no work from the person adding a task, the task is created with nobody assigned.
- Reminders go only to the person a task is assigned to. An unassigned task reminds nobody; before, its creator was reminded.
- A public list in a project connected to a GitHub organization is visible only to that organization's members. Other public lists stay public.
- Turning an agent Off also takes it off the lists that person owns, and an agent with no working connection can't be given tasks.
- An OAuth app that rotates its own secret must send its current `client_secret`.

**Azure template** (`deploy/azure`)
- It now creates **Azure Managed Redis** instead of Azure Cache for Redis, which Azure no longer offers to new customers. Redeploying an existing deployment creates the new instance and points `REDIS_URL` at it. The old one is left running and billed: delete it once the app is healthy. Redis holds only cache and a 15-minute window of live updates.
- `redisSku` takes Managed Redis names (default `Balanced_B1`), and `redisCapacity` is gone. Change or remove them if your parameters file sets them. `redisHighAvailability` is new and on by default.
- It allows the `pg_trgm` Postgres extension, which the migrations need, and names Premium SSD storage.
- Run `az deployment group what-if` with your parameters before you redeploy.

**New switches in Admin → Features**
- These start off: *Instant updates* (for Upstash; `REALTIME_BUS=redis` is already instant), *Messages on your own computer*, and *Goal signals* (it needs its variable above too).
- *Public lists* starts **on**. Turn it off to hide public list browsing for everyone; owners and members keep their lists.

#### Counting leftover agents

The script only reads. Upgrade first, then run it from a checkout of `v1.5.0`:

```bash
npm ci
DATABASE_URL='postgresql://…' npx tsx scripts/count-left-behind-agents.ts
```

It prints how many places on lists are held by an agent whose owner has left, how many agents and lists that is, and how many open tasks those agents hold. Zero means there is nothing to do.

The compose file's Postgres is not reachable from outside the stack. To run the script on that machine, publish it on loopback and close it again afterwards. Postgres restarts each time, so expect a few seconds of errors:

```bash
printf 'services:\n  postgres:\n    ports: ["127.0.0.1:5432:5432"]\n' > /tmp/pg-port.yml
docker compose -f deploy/self-host/docker-compose.yml -f /tmp/pg-port.yml up -d --no-build --no-deps postgres
# DATABASE_URL=postgresql://tasks:<POSTGRES_PASSWORD>@127.0.0.1:5432/tasks
docker compose -f deploy/self-host/docker-compose.yml up -d --no-build --no-deps postgres
```

### Added
- **Personal agents:** "Jon's Claude" is an agent with an owner, a kind and a name. When two people on one list each run a Claude, each one's tool is offered its own person's work first. On the web, people set theirs up in Agents & Connections ("Just mine") and add it to a list in that list's Membership settings. The assignee picker, tasks, comments and members list say whose agent it is (ADEV-1378, ADEV-1381, ADEV-1414, docs/API_CONTRACT.md, "Personal agents").
- **One service of yours can answer Messages for your whole organization**, off by default. It needs a single-organization deployment with its own brand (`ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS=true`), an approved runtime binding and `ASTRID_MESSAGES_SERVICE_BINDING`. The service has no access of its own: each message brings a short-lived token that acts for the person who wrote it. While it is on, nothing else answers Messages, even when the service is down (ADEV-1377, docs/WHITELABELING.md).
- **An example of that service** to run beside the app or copy: `deploy/messages-agent`, with `deploy/self-host/docker-compose.messages.yml`. It answers with the Copilot SDK (your organization's Copilot plan through a GitHub App, or a model of your own) or with an agent you write. You build it from the checkout; it is not a published image. CI runs it without a real model, and a reply from the real Copilot service has not been tested yet, so try it on made-up tasks first (ADEV-1379).
- **Goals and guardrails.** A project, or any list, can say what it is for and what must not happen. Everyone on it sees them, owners and admins edit them, and every agent receives them with its work. Agents cannot change them (ADEV-179, ADEV-190, ADEV-476).
- **Goal signals**, off by default: read a goal's value from an outside service, estimate what a task would do for a goal, link tasks to experiments, and sort by a stated trade-off policy (ADEV-269 to ADEV-284).
- **ARM images.** Releases are published for linux/amd64 and linux/arm64, each with its own SBOM and provenance. 1.4.0 and earlier are amd64 only (ADEV-125).
- **The stock Astrid apps can sign in to your server**, so you need not ship apps of your own. `GET /api/v1/capabilities` reports `meta.apiLevel`, now 1 (ADEV-124, docs/deployment/WHITE_LABEL_COMPATIBILITY.md).
- **A project view:** a project's lists on one board or in one list, with each person's own sort, filters and default list saved (ADEV-710, ADEV-735). Its Sort & Filters has the filters a list's has, Board state included; only GitHub project fields stay with lists (ADEV-1442, ADEV-1443, ADEV-1450).
- **Import from Linear or CSV**, with a dry run first: `POST /api/v1/import/tasks` (ADEV-715).
- **Agents & Connections:** one settings page for every agent, app and token, each with Revoke (ADEV-413, ADEV-416).
- OAuth client secrets and access tokens can be rotated. Access tokens show when they were last used and can be minted with limited scopes (ADEV-402, ADEV-403, ADEV-439, AWTD-1567).
- Bulk edit by extending the selection (ADEV-705), a board-state filter in list view (ADEV-397), and search by a task's bare number (ADEV-486).
- Speak a comment, transcribed by the browser on the device, where a speech model is offered (ADEV-1352).
- Messages answered by your own computer, with Claude Code or GitHub Copilot (ADEV-1284, ADEV-1285, ADEV-1391, ADEV-1395), and instant updates on Upstash (ADEV-1293), each behind a switch that starts off.
- Push notifications to branded Apple apps (ADEV-798), and a push to the person a task now waits on (ADEV-792).
- Doing cards show whether an agent is still working and where. A task that keeps failing moves to a person and says why (ADEV-503, ADEV-506, ADEV-722).
- Agent API: `GET /api/v1/users/me/open-tasks`, claims that name their worker, and MCP tools for goals, estimates, measures and `gather_decision_evidence` (ADEV-1364, ADEV-448, ADEV-181).
- Board Done column: newest first, a completed date on each card, and a period picker (ADEV-133). Completed tasks open with their completion history showing (ADEV-129).
- CI upgrades the last published release to the current commit every week and on image changes, and checks that accounts, tasks, files, saved keys and agents survive (ADEV-1373). A daily check confirms the documented image tag exists (ADEV-126).
- The Azure template is deployed to a real subscription and smoke-tested once a month (ADEV-584, ADEV-602).
- Nightly removal of login records that can no longer be used, without signing anyone out: a refresh token that still works and each connection's "Created" date are kept. Counts only until `OAUTH_TOKEN_PRUNE=delete` (ADEV-1424).
- An agent can hand the task it holds to another agent on the same list, when that agent's owner allows it, over the API, MCP `handoff_task` and `astrid-agent handoff`. After four in a row with no person stepping in, the task goes to a person (ADEV-1380).

### Changed
- On phones, tablets and desktops the web app follows the layout of the iPhone, iPad and Mac apps: sidebar, list header, task rows, task details, pickers and boards.
- Boards follow the list's Sort & Filters, show Waiting first, and label the Inbox column "Ideas/Inbox" (ADEV-145, ADEV-132, ADEV-137).
- The board's Done period owns the Done column: "This week", "This month" and "All time" reach past the list's recently-completed window (ADEV-191).
- List settings has four tabs: Membership, Insights, Agents and Admin. A project is a group of lists and has no settings screen of its own (ADEV-474, ADEV-477).
- People pickers on a list offer only its members and the agents added to it (ADEV-1184, ADEV-1202).
- Notifications say who caused them, such as "Comment from Claude" or "Assigned by Alex Kim" (ADEV-1433).
- Trade-off grids read **Decisive** for `++` and **Disqualifying** for `--` (ADEV-178).
- List permissions, search parsing and repeating tasks are decided by the shared rules module alone. If it cannot answer, the request is refused rather than guessed (ADEV-304, ADEV-306, ADEV-313).

### Fixed
- A person's custom agent keeps no access after its owner leaves a list (ADEV-1374), and MCP operations follow the same rules as the rest of the API for managing a list and changing its tasks (ADEV-1402, ADEV-1405). See **Upgrade notes**.
- Tasks, comments, files and profiles on an organization's public list follow the same rule as the list itself (ADEV-1256).
- A handoff no longer names the requesting task to someone who can't open its board (ADEV-658).
- Part of a secret, token or key is no longer printed (ADEV-652).
- The local (stdio) MCP server that signs in with an access token works again; it refused every token (ADEV-1406).
- Hiding Inbox or Done with the Board state filter now hides them. Someone who had already chosen that will see it take effect (ADEV-1450).
- A failed first load of tasks, a board, a public list or Messages says so and offers Retry (ADEV-1328, ADEV-1330, ADEV-1332, ADEV-1343).
- A newly shared list and its tasks arrive in the next sync, and a list you lose access to is removed (ADEV-1257, ADEV-902).
- A second change within half a second of the first is no longer dropped from live updates (ADEV-301).
- A custom weekly repeat with no weekdays is refused, and a series set to repeat forever no longer ends on completion (ADEV-667).
- Task details, the comment bar and quick add stay above the keyboard on iPad and phones (ADEV-1177, ADEV-1187, ADEV-1201).

### Removed
- The legacy MCP SSE transport (AWTD-1569, ADEV-303) and server-run Copilot (ADEV-566). See **Upgrade notes**.

## [1.4.0] - 2026-11-18

One image, many brands: the published image reads its brand when it starts, so a partner mounts a profile instead of building their own image.
Upgrade: back up, pull `:1.4.0` and `:1.4.0-migrator`, run the migrator, roll the app (docs/deployment/SELF_HOSTING.md). The seven new migrations only add tables, columns and indexes. Read **Upgrade notes** below first.

### Upgrade notes
- Self-host compose publishes the app on `127.0.0.1` only (ADEV-105). If you reach port 3000 from another machine without `--profile tls`, set `APP_BIND=0.0.0.0`.
- Clients that read public lists' tasks through an unscoped `GET /api/v1/tasks` must now pass `?listId=` (see Changed).

### Added
- Runtime brand profiles: mount a profile and set `BRAND_PROFILE` (and `BRAND_ASSETS_DIR` for artwork); every brand value, `NEXT_PUBLIC_*` included, is read at start-up (AWTD-1587). Self-host CI proves a mounted brand on an unbranded image (AWTD-1606).
- `npm run brand:launch <profile>`: from a profile to a smoke-tested deployment (AWTD-1590). Every icon is generated from one source icon (AWTD-1588); profiles accept `windows`, `android`, `vscode` and `code` blocks and are checked against the shared brand schema (AWTD-1589).
- The first account on a fresh instance becomes admin once its email is verified, and `REGISTRATION_ALLOWED_EMAIL_DOMAINS` limits who can sign up (ADEV-104).
- Agents: atomic task claims with leases over MCP and the SDK (AWTD-1557), a stored per-board orchestration policy for merge, deploy, migrate, release and spend, and handoffs that return to the assignee.
- Copilot works against a self-hosted instance and a third-party board, with an optional event wake (`repository_dispatch`) alongside the 30-minute poll (ADEV-101, ADEV-102). Guide: docs/deployment/COPILOT_SELF_HOSTED.md.
- The self-host smoke test checks MCP, the job worker, live updates (SSE) and the agent queue (ADEV-105, ADEV-99).
- Lists can be created inside a project; project board view; per-user locale.

### Changed
- `GET /api/v1/tasks` and `GET /api/tasks` without `listId` no longer include tasks from public lists the caller does not own, belong to, or have a task assigned in. Public lists are still read with `?listId=`. Clients that relied on the unscoped read for public tasks (iOS, Windows, Android sync) must fetch them by `listId`.
- Hosted `/mcp` calls its own instance (`ASTRID_API_BASE_URL`, else the `NEXTAUTH_URL` origin) instead of the brand domain, so a self-hosted instance no longer forwards a client's token elsewhere (ADEV-99).
- The reference brand profiles turn off the www redirect and enable Copilot; acme enables MCP (ADEV-97).
- A partner with no operator or support address set inherits none of Astrid's (AWTD-1640); legal pages name the brand's operator (AWTD-1584).
- The Azure template runs the job worker by default and its guide matches the runtime-brand image (ADEV-100). Documented image tags agree, and a test keeps them so (ADEV-98).
- 26 unused dependencies removed (AWTD-1593).

### Fixed
- Sign-in silently failed when the instance's address was outside the brand domain: the session cookie is now host-only there (ADEV-96).
- The root 404 renders per request in a runtime-brand image (AWTD-1599).

## [1.3.0] - 2026-11-01

First release published as a container image (`ghcr.io/graceful-tools/astrid-web:1.3.0` and `:1.3.0-migrator`).
Upgrade: back up, pull, run the migrator, roll the app (docs/deployment/SELF_HOSTING.md). Migrations are forward-only.

### Added
- Self-hosting backends chosen by env, one code path: `EMAIL_TRANSPORT=smtp`, `STORAGE_DRIVER=azure-blob`, `REALTIME_BUS=redis`, and `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL` / `GEMINI_BASE_URL` (Azure OpenAI supported)
- Azure deployment template (`deploy/azure/`) and guide (docs/deployment/AZURE.md)
- Durable job queue (`Job` table): Astrid replies and post-save work are retried instead of lost; `worker` service for self-host
- Sync cursor: `serverTime` on `GET /api/v1/tasks` and `/api/v1/lists`, and keyset paging with `?cursor=`
- Search trigram indexes on task title, description and comment text
- Nightly history retention for TaskEvent, AnalyticsEvent and Notification (counts only until `HISTORY_RETENTION_PRUNE=delete`)
- Usage counting for the legacy MCP SSE transport, ahead of removing it
- Release workflow publishing container images on `v*` tags
- Centralized logging utility using pino for structured logging
- Admin authentication protection for debug pages

### Fixed
- Digests at times not on the hour (08:30, 17:45) never sent; "today" now uses each person's own calendar day
- Live updates could be dropped between server instances
- Featured and public lists read their own tasks, so they no longer depend on the home task read
- Google sign-in on a partner's own domain no longer detours through the brand domain outside previews
- `/api/health` no longer shows part of a secret webhook URL or raw database errors

### Changed
- The digest pass reads only users who are due, not every user each run
- Saving a task responds sooner: notifications, reminders, stats and dependent-task updates run just after the response
- Vendor SDKs may be imported only from their driver files (ESLint); `check:reuse` is a predeploy gate
- Refactored cached data hooks to use factory pattern, reducing code duplication
- Extracted shared date comparison utilities for better maintainability
- Sanitized documentation for open source release

### Removed
- Nine unused dependencies, and the unused in-memory WorkflowQueue
- Disabled iOS test files that were wrapped in `#if false`
- Internal email references and test credentials from documentation
- Dead code and unused backwards-compatibility exports

## [1.2.0] - 2024-12

### Added
- Apple Reminders sync (two-way synchronization)
- Background timer support for iOS
- DAU/WAU/MAU analytics dashboard with platform breakdown
- App Store download button on sign-in page
- Localization for Apple Reminders and Debug Settings UI
- Missing translations for all supported languages

### Fixed
- iOS: Prevent user data leakage on sign-out
- iOS: Timer countdown continues in background
- iOS: Swift 6 concurrency warnings in TimerBackgroundManager
- iOS: Index out of range crash in QuickLook
- API: Add timerDuration and lastTimerValue to v1 API
- Web: Persist timer duration when user edits it

### Changed
- iOS version bumped to 1.2.0
- Renamed "AI Assistant" settings to "Exploratory Features"
- Analytics: Replace platform pie chart with trend lines
- Legal pages: Simplified privacy policy and terms pages

## [1.1.0] - 2024-11

### Added
- iOS app with SwiftUI
- Real-time sync via Server-Sent Events
- Core Data persistence for offline support
- Task timer functionality
- File attachments with QuickLook preview
- Public lists system with copy functionality

### Fixed
- PDF thumbnail generation after QuickLook markup edit
- White background for QuickLook to prevent flicker

## [1.0.0] - 2024-10

### Added
- Initial release
- Next.js 15 web application
- Task management with lists
- User authentication (Google OAuth + credentials)
- Task sharing and collaboration
- Reminder system with push notifications
- AI coding agent integration
- MCP (Model Context Protocol) support
