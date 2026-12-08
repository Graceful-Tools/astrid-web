# Astrid vs Linear

**Re-drawn 2026-12-08.** Supersedes the 2026-08-19 re-review. Astrid's side was read from
the code on `main` in all five repos (web, iOS and Mac, core, Android, Windows). Linear's
side was read from linear.app the same day (pricing, docs, changelog); the few rows taken
from memory are listed under [Not verified](#not-verified).

Two things changed since August:

- **Astrid finished the "half-closed" items.** The command palette, notifications, the
  search client and insights were built-but-unreachable in August. All four now reach a
  person (see [What changed since August](#what-changed-since-august)).
- **Linear shipped agents.** In 2026 it added its own agent, cloud coding sessions,
  scheduled automations, agent guidance and an official MCP server. Agents are no longer
  open ground. Astrid's edge is how much control it gives over them, not that it has them.

---

## What each product is

- **Linear** is a planning system for product and engineering organisations: workspace,
  teams and issues, with cycles, projects, initiatives, triage and customer requests on
  top. Closed source, cloud only, priced per seat.
- **Astrid** is a task manager that grew a board and an agent workflow. One primitive, the
  list, does the work of folder, permission boundary, chat channel and agent instructions
  ([PROJECT_MODE.md](./PROJECT_MODE.md)). MIT-licensed, self-hostable, aimed at teams of 1
  to 10 who run work through AI agents.

## Feature by feature

| Area | Linear | Astrid |
| --- | --- | --- |
| Hierarchy | Workspace, teams, sub-teams, projects, initiatives | Lists and projects. No workspace or organisation. |
| Board | Per-team workflow states | Inbox, Ready, Doing, Waiting, Done, plus custom states (`Task.statusRole`, `Project.customStates`). Behind the `project_mode` flag. |
| Cycles, roadmap, milestones, initiatives | All native | None native. Iterations and milestones are only mirrored from GitHub Projects. |
| Estimates | Points and t-shirt scales | No points. AI impact, risk and effort estimates (`TaskEstimate`), behind `goal_signals`. |
| Triage | Triage inbox, rules, Triage Intelligence (Business and up) | The Inbox column and stuck-task escalation ([spec](../specs/STUCK_TASK_ESCALATION.md)) |
| Views, filters, bulk edit | Shared custom views, bulk edit | Sort and filters are personal per list, and the board honours only some of them. No shared view and no bulk edit yet; all three are planned (see [Lists do the job of labels and views](#lists-do-the-job-of-labels-and-views)). |
| Labels | Native, grouped | A label is a flavour of list (`LIST_TYPE_LABEL`, `lib/list-flavors.ts`): a tag with no chat, defaults or agent config. Search filters on it. Nothing in the web app offers to make one yet. |
| Relations | Blocking, related, duplicate | Blockers (`TaskDependency`) and subtasks |
| Analytics | Insights (Business), dashboards (Enterprise) | Per-list insights: created vs completed, time in each column |
| Documents and updates | Documents, project updates, Pulse digest | List chat and comments. No documents. |
| Customer feedback | Customer requests; Asks by Slack, email and forms | Email-to-task |
| Assigning to an agent | A human stays the assignee; the agent is a contributor | The agent is the assignee, with a claim, a 15-minute lease and a heartbeat ([AGENT_CLAIM_API.md](../AGENT_CLAIM_API.md)) |
| An agent asks a person | A reply inside the agent session | The card goes back to that person, with a "New question" or "Waiting on you" pill, and Decision cards with numbered options and trade-off grids ([DECISIONS.md](../DECISIONS.md)) |
| Limits on agents | Guidance text, app approval, spend limits | A policy per project and per list: eight action switches (merge, deploy, migrate, release, spend and others) and approval cards bound to a commit (`lib/orchestration-policy.ts`) |
| Where agents run | Linear's cloud sandbox, billed in credits, or a third-party agent | Your machines and your AI subscriptions: queue polling, webhook or MCP ([support matrix](../AGENT_INTEGRATION_SUPPORT_MATRIX.md)) |
| Built-in assistant | Linear Agent, in every surface, on all plans | "Astrid" in list chat; on-device on iOS |
| Goals and experiments | Initiatives, without measures | Goals, guardrails, measures and experiment links, behind `goal_signals` ([spec](../specs/GOALS_GUARDRAILS_SIGNALS.md)) |
| MCP server | Official, hosted, can be limited to teams | Hosted and local; tools cover the queue, claims, handoff, blockers, policy and goals |
| GitHub | PR linking and automation | Two-way issue sync; GitHub Projects as a backend (partial) |
| Other integrations | Slack, Teams, Figma, Sentry, Zendesk, Intercom, Zapier, importers | Google Tasks, Apple Reminders, an ICS feed, ChatGPT Actions. No Slack, Zapier or importers. |
| API | GraphQL, webhooks, OAuth apps | REST v1, OAuth, an SDK ([API_CONTRACT.md](../API_CONTRACT.md)). Outgoing webhooks serve agents only. |
| Apps | Web, Mac, Windows, iOS, Android, all released | Web and Mac released. iOS on TestFlight. Android and Windows built, not in stores. |
| Offline | "A failsafe" | Native apps are local-first (astrid-core's cache and write journal); web has an offline cache |
| Personal tasks | Owned by a team; no private to-dos | Private lists, Today, repeating tasks, timed reminders with snooze, quick-add parsing, a timer |
| Admin and security | Guests, private teams, SAML, SCIM, audit log, SOC 2, ISO 27001, HIPAA, EU hosting | List roles and one OIDC provider per deployment. No SAML, SCIM, guest role, general admin audit log or certifications. |
| Hosting and licence | Cloud only, closed source | MIT, Docker self-host ([SELF_HOSTING.md](../deployment/SELF_HOSTING.md)), whitelabel ([WHITELABELING.md](../WHITELABELING.md)) |
| Price | Free up to 250 issues; $10 and $16 per seat a month, billed yearly; Enterprise; AI credits on top | No billing exists |
| Languages | Not verified | 12 on web |

## Astrid's strengths

1. **Agents own the task.** Claim and lease, handoff, hand-back, escalation when an agent
   stalls, and a policy per action. Linear keeps a human as the assignee and has no
   equivalent of the per-action switches or commit-bound approvals.
2. **Decisions are structured.** A Decision card turns an agent's question into a tap.
   Linear's equivalent is free text in a session.
3. **No platform charge for agents.** Astrid drives agents on your own machines under
   subscriptions you already pay for. Linear's coding sessions bill credits on top of seats.
4. **Open and ownable.** MIT, self-hosted, whitelabel. Linear offers none of the three.
5. **It works for one person.** Private lists, repeating tasks, reminders, email-to-task,
   and sync with Apple Reminders and Google Tasks. Linear has no private to-dos.
6. **Local-first native apps from one Rust core**, with the rules fixture-tested on every
   platform ([PRODUCT_CONTRACT.md](../PRODUCT_CONTRACT.md)).
7. **Goals with measures and experiments.** Linear has no equivalent. Flag-gated today.

Two strengths from the August review still hold: status is an indexed field on the task, so
"everything Ready across every project" is one cheap query, and `TaskEvent` is an audit
trail written on both API surfaces.

## Astrid's weaknesses

1. **No planning layer.** No cycles, roadmap, native milestones, initiatives or points.
2. **No organisation model.** No workspace, SAML, SCIM, guests, general admin audit log or
   certifications. This blocks selling to anything larger than a small team.
3. **Missing daily basics.** Bulk edit, a view a team shares, a board that follows the
   list's filters, and related or duplicate links. The first three are planned as
   refinements of the list, not as new things: see
   [Lists do the job of labels and views](#lists-do-the-job-of-labels-and-views).
4. **No way in.** No importer from Linear, Jira or CSV, and no Slack or Zapier.
5. **Distribution.** The board is request-gated, only web and Mac are released, iOS has no
   remote push that we could find, and there is no billing.
6. **Linear's agent offering is broad.** A built-in agent, a cloud sandbox with PR review
   on mobile, and nine listed third-party agents.

## Linear's weaknesses

- Cloud only, closed source and per-seat. A guest costs a full seat. SAML, SCIM and the
  audit log are Enterprise only; private teams and guests need Business.
- A fixed data model: no custom fields, limited workflow changes.
- Offline is a fallback. No private personal tasks. No time tracking found.
- No native "assign to Claude Code" integration that we could confirm. It runs inside
  Linear's paid coding sessions or through third-party bridges.

## Lists do the job of labels and views

Astrid has one primitive, the list, and does not add a second way to do the same thing
(Jon, 2026-12-08). Two Linear features are therefore met by refining the list, not by
adding a label type or a view type:

- **Labels.** A Linear label is a tag on an issue; an issue can carry several. An Astrid
  task can be in several lists, so putting it in a "Bug" list labels it. For a tag that
  should not carry a chat channel, defaults or agent instructions, the list has a label
  flavour (`LIST_TYPE_LABEL` in `lib/list-flavors.ts`): still a list, so filtering by it is
  the existing "in lists" filter. What is missing is small: the web app does not yet offer
  to turn a list into a label. That refines the list; it does not add a second thing.
- **Shared views.** A Linear view is a saved filter the whole team opens. Astrid's
  sort and filters became personal on 2026-09-13, because changing your own filter silently
  changed everyone's (`lib/list-view-preferences.ts`), and people cannot be added to a
  saved filter (`canUserBeAddedAsMember` in `lib/list-permissions.ts`). The planned
  refinement keeps your view yours and gives each list one default view that an owner or
  admin sets on purpose (ADEV-694). No view picker and no second kind of list.

The August review counted "no label picker" as a half-closed gap. It stays small: the
label flavour exists, and the remaining work is offering it.

## What to build next

Ranked by what a person switching from Linear would miss first:

1. **Three refinements of the list** (Jon, 2026-12-08), each built in astrid-core and
   rendered on every platform, with no new controls where that can be avoided:
   - a list's shared default view, with each person's view still their own (ADEV-694);
   - the board follows the list's sort and filters, including "in lists", so a board can
     be filtered by another list or a label (ADEV-695);
   - bulk edit by extending the selection, with no toolbar or mode (ADEV-696).
2. **A way in:** an importer (Linear and CSV first), then Slack.
3. **Release what is built:** take the board out of the request gate, ship iOS to the App
   Store, and decide Android and Windows.
4. **The planning layer:** points and cycles, only if teams ask. It is Linear's home
   ground, and Goals with measures may serve a small team better.
5. **Organisation model:** defer until a customer needs it
   ([PLATFORM_ASSESSMENT_2026-11.md](../architecture/PLATFORM_ASSESSMENT_2026-11.md)).

## What changed since August

| August 2026 said | Now |
| --- | --- |
| Command palette: model only | Shipped: `components/command-palette-dialog.tsx`, bound in `hooks/useKeyboardShortcuts.ts` |
| Notifications: no producer, no consumer | Both exist: `lib/notification-store.ts`, `components/notification-bell.tsx` |
| Search: no client | Shipped: `hooks/use-task-search.ts` |
| Insights: not started | Per-list insights: `components/list-insights/ListInsightsPanel.tsx` |
| Relations: not started | Blockers shipped (`TaskDependency`); related and duplicate links are still missing |
| Labels: no picker | Still true. The label flavour and the API to convert a list exist (`lib/list-flavors.ts`), and label chips draw (`components/task-detail/TaskDetailListsRow.tsx`), but nothing in the web app offers the conversion. |

The lesson from August stands: something built but unreachable counts as not done. The
flag-gated features are in that state now: `goal_signals`, `task_cost`, `google_tasks`
and the request-gated board.

One older lesson also stands. Status was twice stored as a list membership and twice
shipped a duplication bug, until it became a field on the task (2026-08-02). An attribute
of a task stored as a membership is the shape to watch for. Labels are modelled that way on
purpose, which is why `lib/list-flavors.ts` holds the one filter for them.

## Not verified

- Which Astrid flags (`project_mode`, `goal_signals`, `task_cost`, `google_tasks`) are on
  in production, and for whom.
- Astrid iOS remote push: only local notifications were found in the code.
- The download page advertises "calendar views"
  (`downloadPage.featureViews` in `lib/i18n/locales/en.json`). No calendar view was found.
- Linear details taken from memory, not re-read on 2026-12-08: estimate scales, bulk
  actions, GitHub PR automation, the GraphQL API and its language support.

## Sources

Astrid, on `main` on 2026-12-08: `prisma/schema.prisma`, `lib/feature-flags.ts`,
`lib/orchestration-policy.ts`, `lib/task-attention.ts`, `lib/agent-queue.ts`,
`lib/list-flavors.ts`, `lib/goal-signals.ts`, `components/projects/`,
`deploy/self-host/docker-compose.yml`, and the READMEs of astrid-ios, astrid-core,
astrid-android and astrid-windows.

Linear, read 2026-12-08:
[pricing](https://linear.app/pricing) ·
[changelog](https://linear.app/changelog) ·
[agents](https://linear.app/docs/agents-in-linear) ·
[agent interaction](https://linear.app/developers/agent-interaction) ·
[Linear Agent](https://linear.app/docs/linear-agent) ·
[coding sessions](https://linear.app/coding-sessions) ·
[AI credits](https://linear.app/docs/ai-credits) ·
[MCP](https://linear.app/docs/mcp) ·
[triage intelligence](https://linear.app/docs/triage-intelligence) ·
[roles](https://linear.app/docs/members-roles) ·
[private teams](https://linear.app/docs/private-teams) ·
[security](https://linear.app/security) ·
[import](https://linear.app/docs/import-issues) ·
[downloads](https://linear.app/download)

Related: [PROJECT_MODE.md](./PROJECT_MODE.md) ·
[project-status-board.md](./project-status-board.md) ·
[../PRODUCT_CONTRACT.md](../PRODUCT_CONTRACT.md)
