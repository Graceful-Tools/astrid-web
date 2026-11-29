# Spec: Project Settings

*Spec of record for the one project settings screen, what moves onto it from list settings,
and the checklist that keeps goals and guardrails whole. Tasks **ADEV-429** to **ADEV-434**.*

Status: **decided, not implemented** (2026-11-28). Scope is the web app. The native apps'
project settings were not surveyed. Boards and lists do not change: Jon reviewed four phone
layouts on 2026-11-28 and kept the current board design, and Ideas/Inbox stays on every board.
Companion to [GOALS_GUARDRAILS_SIGNALS.md](./GOALS_GUARDRAILS_SIGNALS.md), which governs what
goals, guardrails, signals and the trade-off policy *do*; this file governs only **where their
settings live**.

> The rule, in Jon's words (2026-11-28): *"I'm worried by simplifying you are going to drop
> the utility of the goals and guardrails. Focus on simplifying UI but not losing utility."*

So: **settings move and get grouped, and nothing about goals and guardrails goes behind an
"Advanced" disclosure.**

One deliberate exception, also Jon's (2026-11-28, on seeing the design): *"the goals and
guardrails has too many fields. It should be a link to an api to read the metric and users
should not add the current metric (since that will be pulled from the data source). 'Tracked
as a number', all that is BS. It should just read a number or a state from a service."* The
utility is the reading from a service. The hand-entered fields go (§2).

## Why

The project dialog is small. The complexity is that a project's settings live in five places,
three of them inside a *list's* settings:

| Setting | Where it lives today |
|---|---|
| Name, colour, description, goals and guardrails, metric services | The project dialog (`components/projects/ProjectSettingsDialog.tsx`), from the board's gear |
| Which lists belong to the project; the task ID prefix | List settings → Admin → "Board View" (`components/list-admin/BoardViewSection.tsx`) |
| Custom statuses | List settings → "Statuses" tab |
| Agent policy for the project, including the trade-off policy | List settings → Admin → "Agent policy" (`components/list-admin/OrchestrationPolicySection.tsx`), behind a "This project / This list" scope |
| The list of projects | Settings → Projects |

## 1. One screen

Project settings becomes one screen. It opens the same way from the board's gear, from
Settings → Projects, and from a list in the project. Sections, in this order:

| # | Section | Holds |
|---|---|---|
| 1 | Goals & guardrails | Goals, guardrails, and "How ideas are judged" (the trade-off policy) |
| 2 | Agents | Routing, what agents may do on their own, who questions go to |
| 3 | Statuses | The board's custom columns |
| 4 | Lists | The lists in the project |
| 5 | Basics | Name, description, colour, task ID prefix, delete |

There is no Data sources section (Jon, 2026-11-29, ADEV-475): each goal and guardrail picks its
own source in "Read it from" (§4).

**How it opens and saves (Jon, 2026-11-29, ADEV-446).** Project settings and list settings are
both one shared **near full-screen pop-up** (`DIALOG_NEAR_FULLSCREEN` in `components/ui/dialog.tsx`):
the whole window less a small margin, full screen on a phone, with the header and section links
fixed and the body the only thing that scrolls. Project settings **saves as you go**: every field
saves on blur or after a short pause with a Saved / Could not save state beside it, there is no
Save or Cancel, Done closes, and a failed save keeps what was typed and keeps the pop-up open. The
same fields (including description and colour) show from every entry point. The project changes are
behind `project_settings`; the shared size for list settings ships ungated. List settings already
saves as you go (name and description on click-outside, the rest on change), so its tabs are unchanged.

A row of section links sits under the title. Goals & guardrails is first because it is what a
project is for.

## 2. Goals & guardrails

A goal or a guardrail reads a number or a state from a service. Nobody types the value.

**A goal is:**

| Field | Notes |
|---|---|
| Goal | Text |
| Read it from | Data source and metric. Optional |
| Target, by | Both optional |

**A guardrail is:**

| Field | Notes |
|---|---|
| Guardrail | Text |
| Read it from | Data source and metric. Optional. With one the guardrail is enforced; without one, people and agents judge it |
| Must stay at most / at least, and the limit | Only when the service returns a number |

**Removed from the editor** (ADEV-434): Measure, Current, the "Track as a number" switch,
Unit, "Better when", Baseline, "Stale after", and the Stated / Enforced choice.

| Removed | Comes from instead |
|---|---|
| Current value, unit, time, history | The data source's reading. The metric-source contract already returns `value`, `unit`, `at` and `series` |
| Direction | Inferred from the target against the reading, when a target is set |
| Baseline | The first reading |
| Stale after | The existing default, 48 hours |
| Stated / Enforced | Whether a data source is linked |

**A state, not only a number.** The metric-source contract returns a numeric `value` today.
ADEV-434 extends it, additively, so a metric may return a state (for example ok / breached).
A goal or guardrail reading a state needs no limit. That change is recorded in
[GOALS_GUARDRAILS_SIGNALS.md](./GOALS_GUARDRAILS_SIGNALS.md) by the same task.

**Kept:**

- A goal with no data source is valid: text only. Agents and the API can still record a
  reading through the measure endpoint and `update_goal_measure`; it shows read-only.
- Stored values are not deleted. A goal with a hand-entered current value keeps showing it,
  read-only, until a data source is linked. No migration rewrites data.
- Everything downstream that reads `GoalMetric` (progress, staleness, guardrail violations,
  the estimator and experiment requests) keeps working with the inferred values.

Two further changes, both additive:

- **Each goal shows its live state where it is edited**: current value, percent of target,
  history line, updated or stale, and how many tasks served it. Today that appears only in the
  goals strip on the board. The strip stays.
- **"How ideas are judged" sits beside the goals.** This is the trade-off policy: its switch,
  the seven thresholds and the goal priority order. It moves here from the list's Agent policy
  section because every part of it is about goals. It is shown in the open.

## 3. What moves out of list settings

| Moves | From | To |
|---|---|---|
| Project agent policy: routing, the nine per-action settings, who questions go to | List → Admin → Agent policy, "This project" scope | Agents |
| Trade-off policy | Same | Goals & guardrails → How ideas are judged |
| Custom statuses | List → Statuses tab | Statuses |
| Lists in the project | List → Admin → Board View (project picker) | Lists |
| Task ID prefix and rename | List → Admin → Board View | Basics |

List settings then holds only list things:

- **Board View** becomes one row: the project's name, linking to its settings, or "Create a
  board" when the list has none. "Disable Board" stays reachable from that row.
- **The Statuses tab is removed**, leaving Membership, Insights and Admin.
- **Agent policy** becomes one line, "Follows the project", with "Change for this list"
  opening the existing list-scope controls, unchanged.

How policy resolves does not change: a list's override wins over the project, which wins over
the default.

**Built (ADEV-430), behind `project_settings`.** With the flag on, list settings shows the
one-row Board View, no Statuses tab and the "Follows the project" agent policy line; the project
screen gains Agents, Statuses and Lists, and Basics gains the task ID prefix. Creating a board
from a list still asks for the prefix there, since no project exists yet to rename. Off, list
settings is unchanged.

## 4. Data sources: no section, a choice on each goal

**Built (ADEV-475).** "Read it from" on a goal or a guardrail is one picker: the project's
connected metric services, the services it has not connected yet (from `/api/v1/capabilities` →
`goalSignals.metricSources`), and a custom endpoint where `customEndpoints` is on; then the
metric. Choosing an unconnected service creates the connector in the row
(`POST /api/v1/projects/:id/connectors`) and tests it; a custom endpoint opens its URL and key
fields inline first. A connected service is offered to the next goal with no prompt. The reading,
or the failed test, shows in the row. A connector is removed with its last goal or guardrail
(unless a task experiment reads it). No id is shown or typed, a stored key is never shown again,
and the stored `metric.source { connectorId, metricKey }` is unchanged. The old
`ProjectConnectionsSection` is deleted.

**Experiment and estimator connectors** are not goal readings. The only web places that create
them were that section; they are read by the task experiment picker (`ExperimentLinkForm`, which
lists `kind: "experiment"` connectors). They now have one row each under "How ideas are judged"
(`JudgingSourcesRow`), connecting inline the same way. Estimator connectors still only record the
project's choice of service (see below).

What follows is the ADEV-431 history, kept for the reasons behind the kinds.

`ProjectConnector` has three kinds: `metric`, `experiment` and `estimator`. The web form sends
`kind: "metric"` only, and nothing else in the web UI appears to create the other two.
ADEV-431 confirms that and, if so, lets "Add" choose the kind. Each row shows its kind and
what uses it.

**Confirmed on `main`, 2026-11-29 (ADEV-431):** the web form sent `kind: "metric"` and nothing
else in the web UI posted to `/api/v1/projects/:id/connectors`, so an experiment or estimator
source could not be added from the web (only through the API). Now "Add" has a kind chooser
(Metrics, Experiments, Estimates) listing that kind's services from `/api/v1/capabilities` →
`goalSignals` (`metricSources`, `experimentSources`, `estimators`). Notes:

- The built-in estimator is not a connector and is not offered. Estimates read the
  environment's estimator services directly, so an estimator row records the project's choice
  of service and has no other effect yet.
- A custom endpoint is offered for metrics and experiments, not estimates.
- Test is shown for metric rows only; the server tests nothing else yet.
- Each row shows its kind and `usedBy`: goals and metric guardrails bound to it, and tasks
  linked to its experiments (`listConnectors`).

## 5. Agent autonomy presets

A shortcut above the nine per-action settings, which stay on screen and editable:

| Preset | Sets |
|---|---|
| A person does it | Every action Never. Today's default (`defaultOrchestrationPolicy()`) |
| Ask first | Every action Ask first |
| On their own | Every action Allowed, except destructive migrations and spending money, which stay Never |
| Custom | Shown when the nine values match none of the above |

The preset is derived from the nine values. Nothing new is stored, so agents and the rules in
astrid-core read exactly what they read today.

## 6. Nothing lost: the checklist

The acceptance test for the whole change: **every row below is present on the project screen
(or unchanged where it lives), and none takes more taps to reach than before.**

| Capability | After |
|---|---|
| A goal: statement, data source and metric, optional target and date | Goals & guardrails |
| A goal's value, unit, history and updated/stale state, with nothing typed | Read from the data source |
| A goal with no data source; a reading recorded by an agent or the API | Goals & guardrails, shown read-only |
| A guardrail: statement; enforced when it has a data source; a limit for a number, none for a state | Goals & guardrails |
| Hand-entered values stored before the change | Still shown; nothing deleted |
| Per-goal progress, history, updated/stale, tasks served | Board strip, and now also on each goal |
| Linking a task or a list to a goal | Unchanged (task detail, list settings) |
| Data sources: connect, test, remove | On the goal or guardrail row (ADEV-475); experiment and estimate services under How ideas are judged |
| Trade-off policy: switch, seven thresholds, goal priority | Goals & guardrails → How ideas are judged |
| Routing, nine per-action settings, who questions go to | Agents |
| A list's own override of the agent policy | Unchanged (list settings → "Change for this list") |
| Custom statuses: add, rename, reorder, remove | Statuses |
| Lists in the project; task ID prefix and rename | Lists; Basics |
| Estimates, experiment links, decisions, the Pending results column | Unchanged (board, task detail) |

## Out of scope

- Any change to boards, lists, statuses or the Waiting rules.
- Any change to what goals, guardrails, signals or the policy do, beyond §2.
- The native apps.

## Built so far (ADEV-434)

The editor now asks only for what §2 lists. Direction is inferred from the target against the
reading (`inferDirection`), a guardrail is enforced exactly when it has a data source, and a
hand-entered current value stays visible, read-only. Baseline defaults to the first reading and
staleness to 48 hours, as `lib/goals-guardrails.ts` already does for a metric with neither. Stored
values are untouched. Reading a **state** from a metric is the contract change recorded in
GOALS_GUARDRAILS_SIGNALS.md and is a follow-up task.

## Tasks

| Task | Title | Starts |
|---|---|---|
| ADEV-429 | Project settings: one screen, with goals and guardrails first | Ready |
| ADEV-430 | Move project-level settings out of list settings into the project screen | After 429 |
| ADEV-431 | Data sources: add experiment and estimate services from the project screen | After 429 |
| ADEV-432 | Agent autonomy presets, on top of the nine per-action settings | After 430 |
| ADEV-434 | Goals and guardrails: read the value from a data source, drop the hand-entered fields | After 429 |
| ADEV-433 | Project settings: check nothing was lost | After 430, 431, 432 and 434 |
