# Spec: List settings, goals and guardrails

*Spec of record for where a list's settings live (including goals, guardrails and agent settings),
and what a goal and a guardrail are. Task **ADEV-474** (step 1 of 4). It **supersedes** the
project settings spec of 2026-11-28 (ADEV-429 to ADEV-435, ADEV-446), which gave a project its
own settings screen.*

Status: **step 1 built** (2026-11-29). Scope is the web app. Companion to
[GOALS_GUARDRAILS_SIGNALS.md](./GOALS_GUARDRAILS_SIGNALS.md), which governs what goals,
guardrails, signals and the trade-off policy *do*; this file governs only **where their settings
live**.

## Decision (Jon, 2026-11-29): this reverses the 2026-11-28 spec

> "The project settings new UI is really shitty... it really feels complicated. If I want to add
> goals and guardrails to a list, I can't do it. If I want agent settings on a list, I can't get
> to it."

> "List settings are membership, insights, and admin. The board status can be in admin. Agents
> can be in a separate tab. Goals can be in the agents tab."

> "Try not to create a bunch of tabs or tabs within tabs... think about simple, not tabs within
> tabs or various different UI paradigms."

> "A project is just a group of lists. That's it."

The list settings modal is the UI Jon likes. It is extended, not joined by another screen: no
section links, no nested tabs, no disclosures. The separate project settings screen of the old
spec is not the place goals, guardrails, agent policy or statuses are reached from.

The 2026-11-28 spec's own rule still holds: **settings move and get grouped, and nothing about
goals and guardrails goes behind an "Advanced" disclosure.** (Jon, 2026-11-28: *"I'm worried by
simplifying you are going to drop the utility of the goals and guardrails. Focus on simplifying UI
but not losing utility."*)

## 1. List settings: four tabs

`components/list-settings-popover.tsx` shows exactly four tabs, in this order:

| Tab | Holds | Shown to |
|---|---|---|
| **Membership** | Members, roles, leave | Everyone |
| **Insights** | The list's insights | Everyone, except a saved filter (it has no tasks of its own) |
| **Agents** | One scrolling page, below | Who can edit settings |
| **Admin** | Name, colour, image, the board row, default task settings, external sync, recently completed window, list ID, delete | Who can edit settings |

**Agents** is one page, top to bottom (`components/list-settings/ListAgentsSettings.tsx`):

1. **Goals and guardrails**: the goals editor, saved as you go (after a short pause, and when the
   tab is left) against the list's project (`PUT /api/v1/projects/:id/goals`), each goal showing
   its live reading as the project screen does. A list in a project shared with other lists says
   in one plain line that the goals are shared with the N other lists in that project.
2. **How ideas are judged**: the trade-off policy, directly under the goals.
3. The agent settings, moved from Admin unchanged: the list's AI agent section, the orchestration
   policy (routing, what agents may do alone, who they ask) and the agent instructions.

**Admin** is as before, minus the agent sections. Its **board row** also holds the board's
statuses, drawn inline under the row when the list has a board, the group the list belongs to
(the project picker), and the task ID prefix.

**A project is a group of lists.** Lists in a group share one set of goals and statuses; that is
how they are stored, so nothing migrates. Agent policy keeps its resolution (the list's override,
then the project's, then the default) with the existing scope control.

**Removed from list settings:** the separate Statuses tab; the "link to goal" chips above Admin
(Jon: "that's really shitty, it doesn't really work"; the chips on tasks are unchanged); every
`project_settings` flag branch: list settings shows the same thing to everyone.

**Next:** a list with no project shows the agent settings only (this step). Goals on a list with
no project is step 3.

### The group dialog (ADEV-477, step 4)

The sectioned project settings screen (`ProjectSettingsDialog`, with its `project_settings`
flag) is deleted. What remains for a project is `ProjectGroupDialog`: **name, colour, which lists
are in it, and delete**, saved as you go, with Done to close. Nothing else, and no section links.

| Setting | Where it lives now |
|---|---|
| Name, colour | Group dialog |
| Lists in the project (add, remove) | Group dialog |
| Delete project (owner only) | Group dialog |
| Goals and guardrails, "How ideas are judged", judging sources | A list's settings → Agents |
| Agent policy (routing, the nine per-action settings, who questions go to) | A list's settings → Agents (project scope control) |
| Statuses | A list's settings → Admin |
| Task ID prefix (project key) | A list's settings → Admin (board row) |
| Description | No longer edited in a dialog: the API field remains (`PATCH /api/v1/projects/:id`) |

Entry points: the board's gear opens **list settings** when the board shows one list and the
group dialog when it shows several; in the dialog each list's name opens that list's settings.
Settings → Projects lists the groups and opens the same dialog (its list names are plain text
there, because that page has no list to navigate to). The board row in list Admin does not open
project settings. The `FeatureFlag` row seeded by migration `20261129120000` is left in place
(deleting it would be a data change); nothing reads it.

## 2. Goals & guardrails

A goal or a guardrail reads a number or a state from a service. Nobody types the value.

(Jon, 2026-11-28: *"the goals and guardrails has too many fields. It should be a link to an api
to read the metric and users should not add the current metric (since that will be pulled from the
data source). 'Tracked as a number', all that is BS. It should just read a number or a state from
a service."*)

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

There is no separate Data sources section (Jon, 2026-11-29, ADEV-475): each goal and guardrail
picks its own source in "Read it from", and connecting a service happens in that row.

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
  history line, updated or stale, and how many tasks served it. The goals strip on the board stays.
- **"How ideas are judged" sits beside the goals.** This is the trade-off policy: its switch,
  the seven thresholds and the goal priority order. Every part of it is about goals. It is shown
  in the open.

## 3. Constraints on this change

- UI only: no schema, API or stored-data change. iOS and the agents' tools are unaffected.
- Existing sections and i18n keys are reused; the orchestration policy stays dynamically loaded
  (`npm run check:bundle`).

## 4. Agent autonomy presets

A shortcut above the nine per-action settings, which stay on screen and editable:

| Preset | Sets |
|---|---|
| A person does it | Every action Never. Today's default (`defaultOrchestrationPolicy()`) |
| Ask first | Every action Ask first |
| On their own | Every action Allowed, except destructive migrations and spending money, which stay Never |
| Custom | Shown when the nine values match none of the above |

The preset is derived from the nine values. Nothing new is stored, so agents and the rules in
astrid-core read exactly what they read today.

## Out of scope

- Any change to boards, lists, statuses or the Waiting rules.
- Any change to what goals, guardrails, signals or the policy do, beyond §2.
- The native apps.
- Goals on a list with no project (step 3).
