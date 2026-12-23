# Stuck task escalation

**Status:** implemented on web and iOS/Mac (Jon, 2026-11-30). Not yet on Windows or Android.

A board should show at a glance which tasks need a person. This spec uses the columns for that,
instead of a colour on the card: a task that needs you is in the **Inbox**, assigned to you, and
says why.

## The idea

The board already has the rule for "waiting on a person": it is the Inbox, assigned to that
person, never Waiting (astrid-core Waiting rule R4, `handBack`). An agent's question gets there
through an explicit hand-back. This spec adds the task nobody asked about: one that keeps failing.

"Stuck in Doing" is three different things, and only one of them moves to the Inbox.

| What happened | Where it goes | Who decides |
|---|---|---|
| The worker died once (lease expired, no heartbeat) | **Ready**, so another worker retries | The lease sweep, as before (AWTD-1688) |
| It keeps failing | **Inbox**, assigned to a person, with a reason | This spec |
| A person is working it and it is old | Stays in **Doing** | Nobody moves it |

A person's card is never moved out from under them. Only they know whether they have stopped,
and the lease is a hard fact only for an agent.

## When a task escalates

| Reason (`attentionReason`) | Trigger |
|---|---|
| `agent_stalled` | The task's claim lease expires for the second time in a row (`STALLED_LEASE_LIMIT`) with no person's comment in between. The first expiry still returns it to Ready. |
| `agent_wake_capped` | Agent-caused wakes on the task hit the hourly cap (`agent_wake_capped`, AWTD-1695): two agents are answering each other. Applies to an open task on the board that sits with an agent or with nobody. |

Counting: the expired-lease comments newer than the newest comment a person wrote and the newest
escalation. An agent's own comments do not reset the count, because a run that posts its plan and
then dies has still died.

Not triggers, on purpose: elapsed time in a column and cost overrun. Both need a threshold that
differs by board, and neither is the unambiguous fact the two above are.

A task that is finished and waiting for its deploy or merge (`AWAITING-DEPLOY`, `AWAITING-MERGE`,
`**Awaiting build:**`) is never escalated, as it is never released (ADEV-266).

## What an escalation writes

In one transaction, conditional on the row being as it was read (a heartbeat that renews the
lease first wins):

- `statusRole` to null (Inbox), and the lease cleared.
- `assigneeId` to the board's **escalation target**: the orchestration policy's `escalation`
  (list override, then project, then the default), which with no policy is the list owner. The
  agent that held the task leaves `assigneeIds`; anyone else on it stays, after the target.
- `attentionReason` and `attentionAt`.
- A system comment starting `🙋 Moved to the Inbox`, saying why.

Then, best-effort:

- `TaskEvent` rows: `status_changed` (to Inbox) and `assigned`. The assignment's actor is the
  agent that held the task, so **Reply, Reassign & Ready** (`lib/reply-hand-back.ts`, iOS
  `ReplyHandBack.swift`) sends the task back to that agent in Ready with one tap. That is the
  "send it back" action; there is no second button.
- An `assigned` notification for the target.

With no escalation target (a task on no list anyone owns) the task is released to Ready as before.

## When attention ends

`attentionReason` and `attentionAt` are cleared when the task gets a status, is completed, or is
given to someone else (`attentionClearFor`, called from `updateTaskWithSideEffects`), and when an
agent's `resume` claim takes it Inbox to Doing.

Clients must not trust the stored fields alone. `taskAttention` answers only for an **open Inbox
card** (no status, not completed) with a reason it knows, so a row some other write path moved
still draws nothing, and a reason a newer server adds is ignored by an older client.

## What the board draws

- **Inbox ordering:** escalated cards come first in the Inbox, newest first, ahead of the list's
  own sort. Everything else keeps its order (`floatAttentionFirst`, iOS `TaskAttention.floatFirst`).
- **Reason line on the card:** one line under the title, in the warning ink, with how long ago.
  It replaces the idea card's Estimate control on that card.

| Reason | Web key (`tasks.board.*`) | iOS key (`board.card.*`) | English |
|---|---|---|---|
| `agent_stalled` | `attentionAgentStalled` | `attention_agent_stalled` | Agent left task unfinished (a light grey pill, dark amber text, no icon, no age, same in every theme) |
| `agent_wake_capped` | `attentionAgentWakeCapped` | `attention_agent_wake_capped` | Agents kept waking each other · {age} |
| (accessibility prefix) | `attentionLabel` | `attention_label` | Needs you |

The person's photo is already on the card, because the task is assigned to them.

## Wire

Two optional fields on a task, in every task read:

```json
{ "attentionReason": "agent_stalled", "attentionAt": "2026-11-30T12:00:00.000Z" }
```

Both are absent or null on every task nobody escalated. astrid-core's `Task` model carries them
(`attention_reason`, `attention_at`) so they survive a native client's cache; the reason is a
string there, not an enum, so a new reason is kept rather than dropped. Additive: no API version.

## Where the code is

| Part | Place |
|---|---|
| Rules (pure) | `lib/task-attention.ts` |
| Lease decision | `decideExpiredLease` in `lib/agent-task-claim.ts` (`kind: 'escalate'`) |
| Lease sweep | `services/agent-claim-lease.service.ts` (report gains `escalated`) |
| Target, trail, wake cap | `services/task-attention.service.ts`, called from `lib/agent-wake.ts` |
| Clearing | `services/task.service.ts`, `services/fixall-claim.service.ts` |
| Web board | `components/board-attention-line.tsx`, `components/board-card.tsx`, both boards |
| iOS and Mac | `Astrid App/Core/Board/TaskAttention.swift`, `Views/Board/BoardAttentionLine.swift`, `MacBoardView.swift` |
| Core model | astrid-core `crates/astrid-rules/src/model/task.rs` |

## Not in this version

- **Liveness on Doing cards** (a ring on the avatar while a heartbeat is live). The lease fields
  are already on the wire; it is a client-only follow-up.
- **"Slow" cue for a person's old Doing card.** Needs a per-board notion of typical time in lane.
- **Explicit hand-backs on iOS.** Web sets `agent_question` on an agent's hand-back to a person
  (ADEV-505, `attentionSetFor` in `updateTaskWithSideEffects`) and draws "Agent has a question for
  you" (`tasks.board.attentionAgentQuestion`). iOS needs `board.card.attention_agent_question`.
- **The rule in astrid-core.** The decision is server-side only, so it lives in astrid-web beside
  the lease rules it extends. The client half (`taskAttention`, float-first) is small enough to
  mirror; if a third client copies it, move it to `astrid_rules::board`.
- **Windows and Android.** Both need the astrid-core pin bump, then the same two draws.
