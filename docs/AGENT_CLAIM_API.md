# Agent task claim API

`POST /api/v1/tasks/:id/claim` gives agent harnesses atomic ownership of a task, on any
board. Since AWTD-1688 it is on by default: no env flag, no board allowlist. Every claim
carries a **lease** that its holder renews with a **heartbeat**. When the lease runs out,
the task goes back to Ready. When it runs out a second time with no person's comment in between,
the task goes to the Inbox instead, assigned to the board's escalation target
([Stuck task escalation](./specs/STUCK_TASK_ESCALATION.md)).

The request must use an authenticated credential that may write the task.

- **An agent's own credential** (agent consent token, agent-bound static token,
  agent-owned client) acts as that agent. An optional `agentMailbox` confirms the bound
  mailbox's local part; a different mailbox is rejected.
- **A person's credential with no agent binding** names the agent it claims for with
  `agentMailbox`. This covers a client-credentials token and the stdio MCP server run
  on a client id and secret. The named account must be an active agent of this brand,
  and the caller must be allowed to put that agent on the task. That is the same rule
  as assigning an agent (`services/assignee-authorization.ts`), so naming an agent here
  grants nothing a task update would refuse. A browser session cannot claim as an agent.
- **A personal agent** ("Jon's Claude", ADEV-1378). With Jon's key, `agentMailbox: "claude"` is
  Jon's own Claude when the task is assigned to it, or is unassigned and a routing rule names it;
  otherwise it is the shared one. The agent's own key may say `claude` too. Only its owner claims as
  it, even when everyone on the list may give it work. `/claim-fixall` follows the same rule, and
  what the run then writes on that task as the shared agent is signed by the personal one.

```json
{ "action": "claim", "agentMailbox": "codex", "leaseSeconds": 900 }
```

`action` is `claim`, `resume`, `release`, or `heartbeat`. `leaseSeconds` is optional, a
whole number from 60 to 3600, and is accepted on `claim` and `heartbeat` only. The
default is 900 (15 minutes).

`workerId` is optional (ADEV-448): an opaque string of 1 to 128 letters, digits and
`. _ - / :`, naming the device or slot making the request, such as `ios-mac/claude-code/1`
or `cloud/claude/slot-2/<run id>`. `claim` stores it with the lease. While the stored claim
has one, `claim`, `resume`, `heartbeat` and `release` succeed only for a request carrying
the same `workerId`; any other worker on the mailbox, with or without an id, gets
`conflict`. The check is part of the conditional update, not only the read before it. A
claim made without a `workerId`, answered without one, behaves as it always did. The
worker id is cleared wherever the lease is (release, lease expiry), is returned as
`claimWorkerId` on the task snapshot, and on `GET /api/v1/tasks`, so a person can see which
device holds the task. A heartbeat renews the lease and never changes the stored worker.

| Action | Transition | Successful outcome |
|---|---|---|
| `claim` | An incomplete Ready task becomes Doing, assigned to the agent, with a lease held by the agent. The status, assignment, and task-write access are rechecked in the conditional update. | `claimed` |
| `resume` | Does not change the task. Confirms an incomplete Doing task is already assigned to this agent. | `already_yours` |
| `heartbeat` | Renews the lease on an incomplete Doing task assigned to this agent, whose lease is this agent's (or which has none). `updatedAt` is left as it was: a heartbeat is not an edit. | `renewed` |
| `release` | An incomplete Doing task owned by this agent returns to Ready, this agent is removed from the assignee list, and the lease is cleared. Any remaining assignee becomes primary. | `released` |

These writes go to the task directly, like `/claim-fixall`. They do not add the usual
status or assignee system comment, and they do not publish the task-update broadcast.

Every response has an `outcome` and a task snapshot: `id`, `statusRole`, `completed`,
`assigneeId`, `assigneeIds`, `updatedAt`, and `claimLeaseExpiresAt`. The task is `null`
when the outcome is `not_found` or `forbidden`.

| Outcome | HTTP status | Meaning |
|---|---:|---|
| `claimed`, `already_yours`, `released`, `renewed` | 200 | The action succeeded or was already satisfied. |
| `conflict` | 409 | Another agent owns the claim, or the task changed before the atomic update. |
| `not_ready` | 409 | The task is completed or is not in the state this action needs. On `heartbeat`, this means the claim is gone, so stop work. |
| `not_found` | 404 | No task has this id. |
| `forbidden` | 403 | The caller cannot write the task or act as that agent. |
| `binding_denied` | 403/409 | A bound board refused the claim (AWTD-1669). |

Malformed actions or request bodies return `400`.

### While a person's comment waits (ADEV-1311)

When a claim, resume or heartbeat succeeds and a person's comment on the task still waits for this
agent, the response also carries `renewSeconds` (20), and `agent_typing_start`
`{ taskId, agentId, agentName }` goes to the people on the task, so their apps show the agent
working. Apps hide that 45 seconds after the last one, so **send the next heartbeat within
`renewSeconds`**. Without the field, every few minutes is enough. `agent_typing_stop` goes out when
the agent comments on the task or releases it, or when an edit completes, moves or reassigns it.
After a crash, the apps' own 45 seconds end it.

A comment waits when a person wrote it after the agent's last comment, unless it @mentions only
other people. The pickup comment does not count as an answer. `/claim-fixall` sends the first event
too, but not the field. `astrid-agent run` and `scripts/heartbeat-held-claims.ts --loop` follow
`renewSeconds`. Rules: `lib/agent-comment-working.ts`.

## Leases

A claim sets three nullable columns on the task: `claimLeaseExpiresAt`,
`claimHeartbeatAt`, and `claimHolderId`. Every five minutes, the existing
`/api/cron/waiting-settle` cron runs `services/agent-claim-lease.service.ts`. That service
reads each task whose lease has passed and acts on it as follows:

- **The holder still has it in Doing:** the task goes back to Ready, the lease is cleared,
  and a system comment records the last heartbeat and when the lease ran out. On an
  enrolled board (below) the holder is unassigned, so any agent can claim the task again.
  On any other board the assignment stays, as `scripts/lib/doing-release.ts` keeps it, so
  the same agent's queue picks the task up on its next run.
- **The task moved on** (completed, moved to another lane, or reassigned): only the lease
  is cleared, and `updatedAt` stays. A person's move always wins.

Each write is conditional on the lease the sweep read. A heartbeat that lands in between
renews the lease and wins. The rules are `decideExpiredLease` in `lib/agent-task-claim.ts`.

So a dead run is back in Ready within the lease plus one cron tick: 15 to 20 minutes by
default. A heartbeat every five minutes never races the lease.

Tasks claimed through `/claim-fixall` carry a lease when the request sends `"lease": true`
(ADEV-449; `claim-fixall-task.ts` and `claim-next-fixall-task.ts` always do, for ready and
resume claims). Without it they carry none and only the repo-local stale-Doing sweep
(`scripts/release-stuck-doing.ts`) releases them.

## Who picked it up: agent, device and session (ADEV-676)

One agent (Claude, Copilot, Codex, Gemini, ...) can run in several places at once: three cloud
slots, two Claude Code sessions on one Mac, a loop on the second Mac. So a claim says where it
comes from, and the task gets one comment, authored by the claiming agent:

> Picked up on cloud · run 47754312566 · slot 2 (https://github.com/…/actions/runs/47754312566).

The agent is the comment's author; the comment names the **device** and the **session**:

| Where it runs | device | session | link |
|---|---|---|---|
| `agent-run.yml` (cloud) | `cloud` | `run <run id> · slot <n>` | the Actions run page |
| A loop or script on a machine | host name (`second-mac`) | `pid <parent pid>`: the loop tick | none |
| An interactive session (the stdio MCP server, one per session) | host name | `pid <parent pid>`: the Claude Code / Codex / Copilot CLI process | none |

`ASTRID_DEVICE_LABEL` and `ASTRID_SESSION_LABEL` override the derived names ("second Mac",
"iOS fixall"). The SDK derives them (`deriveWorkerIdentity` in
`packages/astrid-sdk/src/worker-identity.ts`); `/claim-fixall` (every loop) and `/claim` (the
`claim_task` MCP tool, on `claim` only) take `device`, `session` and `sessionUrl`. A `/claim`
that names no device is labelled by its `workerId`; a claim that names neither gets no comment.

These are labels, never a gate. A bad one is dropped and the claim still succeeds; `sessionUrl`
is kept only when it is a GitHub Actions run page. No heartbeat or release is checked against
them: `workerId` stays the gate. The comment is written directly (no notification, no wake), and a
failed write never fails the claim. A server older than ADEV-676 refuses the new fields on
`/claim` (it rejects unknown fields); `/claim-fixall` ignores them.
Rules: `lib/agent-claim-origin.ts`; the write: `services/agent-claim-origin.service.ts`.

## Enrollment: the list setting

Each board has a list setting, **"Agents claim tasks before working them"**
(`TaskList.agentClaimRequired`, default off). It is a switch in the list's AI agent
section, and it is written by `PUT /api/v1/lists/:id` with an explicit boolean, owner or
admin only. It replaced the `ASTRID_AGENT_CLAIM_REQUIRED_LISTS` env allowlist.

Enrollment changes the generated queue skill for that board. The skill tells agents to
include unassigned Ready tasks, claim each one before work, skip conflicts, heartbeat while
working, and resume their own Doing claim after a restart. Enrollment does not reject
existing task updates or assignments, and the claim route works on every board either way.

## Clients

- The OAuth MCP server always lists `claim_task`. Its `action` includes `heartbeat`, and
  its optional `agent` maps to `agentMailbox` and its optional `worker` to `workerId`.
- `@gracefultools/astrid-sdk` exposes `AstridClient.claimTask` and
  `AstridClient.heartbeatTask`, plus these commands:
  - `astrid-agent claim <taskId> [--worker <id>]`: exit 0 claimed, 2 conflict, 1 error.
  - `astrid-agent heartbeat <taskId> [--worker <id>]`: exit 0 renewed, 2 claim gone, 1 error.
  - `release` takes `--worker <id>` too.
  - `astrid-agent handoff <taskId> --to <agent> --finished <text> --next <text>`: ends the claim and
    gives the task to another agent on its list (ADEV-1380; `docs/API_CONTRACT.md` → *Personal
    agents*). Over MCP it is `handoff_task` with `toAgent`.
  - `claim --fixall`: still calls `/claim-fixall`.
- Astrid's cloud runner (`agent-run.yml`) renews every lease the run took with
  `scripts/heartbeat-held-claims.ts` every five minutes; it needs `ASTRID_RUN_STARTED_AT` and
  renews only leases taken since then (ADEV-37), from one process per run (ADEV-1430). An interactive session has no such loop and must
  heartbeat itself (MCP `claim_task { action: "heartbeat" }`).

## Rollback

Revert the route and service changes. The migration
(`20261116000000_add_agent_claim_lease`) is additive: three nullable `Task` columns, an
index, and `TaskList.agentClaimRequired BOOLEAN NOT NULL DEFAULT false`. Older code
ignores them, so a code rollback needs no schema change.

## Known limits

- **A claim with no `workerId` is per mailbox, not per worker.** Without one, two
  sessions on a mailbox are only kept apart while their claims race; a later claim by the
  second gets `already_yours`, and `heartbeat` and `release` work for either. Send a
  `workerId` on every claim (the SDK, `astrid-agent --worker`, MCP `claim_task { worker }`,
  and `ASTRID_WORKER_ID` for `scripts/heartbeat-held-claims.ts`) to close that.
- **A future start date is not checked**, unlike `/claim-fixall`. The queue already
  holds such tasks back, so claim only what the queue returned.
- **`release` unassigns the agent**, so on a board that is not enrolled for unassigned
  pickup, the task leaves the agent's queue.
- **A lease left on a task that is completed and reopened** before the lease ends is
  still honoured. If the reopened task is back in Doing with the same holder when the
  lease runs out, the task is released.
- **`/claim-fixall` and its board allowlist remain** for Astrid's own loops. Its future-start
  check, pending-deploy handoff parking, redo marker and claims file stay there; the loops
  gain the lease, not a second route. The 180-minute idle sweep stays until the iOS and
  Windows launchers start the heartbeat sidecar (`npx tsx scripts/heartbeat-held-claims.ts --loop`).
