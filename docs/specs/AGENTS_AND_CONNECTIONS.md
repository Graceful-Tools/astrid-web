# Spec: Agents & Connections

*Spec of record for the one settings page that replaces "AI Agents" and "Connections", the
rule that ties an agent to a connection, and the catalog that drives the setup flows and the
docs. Tasks **ADEV-412** to **ADEV-418**.*

Status: **decided, partly implemented on web** (2026-11-28). Scope is **every interface**
(2026-11-29, Jon: *"agents and connections still separate on iOS. We should merge these on all
interfaces."*): web, iOS, Mac, Android and Windows. The shared base is two documents: the rules
here (with the core rules task, which moves the section filing, the Connected rule and the
catalog into astrid-core) and the screen's look and behaviour, in
[DESIGN_SYSTEM.md → Agents & Connections screen](./DESIGN_SYSTEM.md) (ADEV-440), which also lists
where web departs from it. The native apps' settings were not surveyed; each rebuilds the screen
from the design spec, not from web's code. Sections 1 to 3 and 5 bind every client; §4 and the
task table below describe the web implementation.

> The ask, in Jon's words (2026-11-28, condensed): *"…all the ways to connect agents and
> APIs. And then even the naming, we're creating like an MCP, but it's in a connection, and
> the language isn't clear … I think maybe that's the right abstraction: where do other tools
> and systems have access to Astrid, and where does Astrid have access to other tools and
> systems. … If I'm trying to add Astrid as an MCP from GitHub or OpenAI it is really easy
> for a user to figure out how to do that. … I go to AI Agents, and Connections and then
> Developer. It all feels complicated. … I think claude@astrid.cc, codex@astrid.cc,
> muse@astrid.cc, copilot@astrid.cc, gemini@astrid.cc and custom agents is super powerful so
> ideally we keep that but make it easier to connect."*

## Why

An inventory on 2026-11-28 found 17 connection surfaces across eight places: the AI Agents
and Connections tabs, Project settings, List settings, Appearance, Reminders, Contacts and
the Start page. The main problems:

- The Connections tab lists, revokes and rotates, but creates nothing. Creation happens in
  AI Agents, apart from a collapsed "Developer" card.
- "Connections" means what can act as you in Settings, and the outside metric services
  Astrid reads in Project settings.
- Two credential types (`OAuthClient`, `MCPToken`) carry about ten user-facing names each
  and are created from five and two places.
- A GitHub Actions credential made from the Start page is an `MCPToken`; made from AI Agents
  it is an `OAuthClient`.
- Docs and copy point at "Settings → API Access" and "Settings → AI", which do not exist.

## 1. One page

"AI Agents" and "Connections" become one settings page, **Agents & Connections**, with
three sections in this order:

| Section | Holds | Action |
|---|---|---|
| Agents | Astrid, Claude, Codex, Copilot, Gemini, Muse and custom agents, each with its mailbox | Connect or Manage per row; "Add a custom agent" |
| Can access Astrid | Tools that act as the user | Add |
| Astrid can access | Services Astrid uses: GitHub, Google, model provider keys, metric services | Add |

**Every connection appears exactly once.** A tool that works as an agent shows on that
agent's row. A tool that works as the user shows under "Can access Astrid". A provider key
shows under "Astrid can access", and an agent that Astrid runs with it names it on its row.

### Which section: the rule

Whose key is held by whom?

- The tool holds an Astrid key or sign-in: **Can access Astrid**.
- Astrid holds the other system's key: **Astrid can access**.

There is no third "both" section. A two-way service is filed by this rule and stays one row
(GitHub is one row under "Astrid can access" although it also sends events back).

## 2. Agents

- **An agent is a mailbox plus one connection.** Without the connection it is only a name.
- Each row shows **Connected** or **Not connected**, how it is connected, and when it was
  last seen. "Needs setup" becomes "Not connected".
- **A Not connected agent cannot be given tasks.** The assignee picker shows "Connect to
  use" for it.
  - **Before ADEV-414 (checked 2026-11-28):** the picker (`/api/v1/users/search`) dropped an
    agent whose mode was Off, or Astrid-runs-it with no provider key, but only when it fell
    back to the user's offerable agents. An agent that was already a member of the list was
    returned whatever its mode, so it stayed assignable. Polling agents always count as
    offered: nothing checks that a harness is actually collecting. The assign API
    (`PUT /api/v1/tasks/:id`) checked list membership only, so any agent could be assigned.
  - **Now:** the picker returns such an agent flagged `isConnected: false` and shows "Not
    connected" with a "Connect to use" link to Settings → Agents. `PUT /api/v1/tasks/:id`
    answers `422 AGENT_NOT_CONNECTED` when a write adds one; an agent the task already has is
    left alone. "Connected" here means the agent's mode and key allow it to work
    (`lib/ai/assignable-agents.ts` → `getNotConnectedAgentEmails`); a polling agent with no
    sign of life is not yet "Not connected" (last-seen is not tracked).
  - **Now (ADEV-1478):** a check that could not be made is not "Not connected". When Astrid
    cannot read the modes, keys, connections or work evidence, and the answer depends on it, every
    path that sets an assignee answers `503 AGENT_CONNECTION_UNKNOWN` ("Try again in a moment"),
    the failed read is logged, and pickers keep the agent's last known state. The connections read
    are the signed-in person's, also when an agent signs the change for them.
  - **Now (ADEV-419):** tasks already assigned to an agent whose connection was revoked stay
    assigned and are flagged on the task's assignee row and on the agent row in Settings
    ("N tasks assigned while not connected"), from `GET /api/v1/users/me/unconnected-agent-tasks`
    (`countTasksAssignedToNotConnectedAgents`). Scope: open tasks the user created or that sit in
    a list they own.
  - **Now (ADEV-437):** one rule answers the settings row, the pickers and the assign API. Since
    ADEV-441 it is astrid-core's (`agent_connections::connected`, asked as `agentRowStatus` and
    `agentNotConnected`), and the section filing, the agent rows and the catalog are core's too
    (`agentSection`, `agentRows`, `agentIdentity`, `connectionCatalog`); web asks them through
    `lib/core-rules/agent-connections.ts`. An agent the user runs is Connected when a live
    connection is filed on it, **or** a connection of theirs has read its queue or heartbeated a
    claim as it in the last 14 days (`AgentListPresence` on boards they own; `loadAgentLastWorkedAt`).
    A harness that signs in as the user and names the agent per call has no `agentMailbox`, so
    that evidence is its only sign. The evidence also feeds "last seen". Not yet done: naming on
    the agent row which connection it uses.
  - **Now (ADEV-1476):** one decision says whether an agent is shown and whether it can be given
    work, with a reason: `off`, `notConnected`, `connectionUnknown`, `notYours`, `notOnList`. It is
    `decideAgent` (`lib/assignable-users.ts`), asked by the search route and the assign API through
    `agentEligibility` (`lib/ai/assignable-agents.ts`) and by the pickers directly. The assign API
    refuses an Off agent with the same `422 AGENT_NOT_CONNECTED`, and the message says it is turned
    off. Turning Codex/OpenAI Off refuses both addresses. `notOnList` only hides an agent from that
    list's picker; the API still takes a shared agent the list does not have (AWTD-887).
- When a connection is revoked while tasks are assigned to its agent, the tasks stay
  assigned and are flagged on the task and the agent row. They are not silently unassigned.
- One connection per agent at a time, as today (one mode per agent).

Each agent row carries one choice (ADEV-1221; it was a question inside Connect until 2026-12-24):

| Choice | What it is | Section rule |
|---|---|---|
| I run it | The user's own tool does the work and reaches into Astrid by sign-in or access key | Can access Astrid, filed on the agent's row |
| Astrid runs it | Astrid does the work with a provider key or authorization it holds | Astrid can access; the agent row names the key |
| Off | Removed from every list the user owns and hidden from assignee pickers; turning it back on does not re-add it; keys and settings are kept | None |

Tapping "I run it", or Connect, opens that tool's steps: at most three, the last one always **Test**.
Somebody with no agent of their own of that kind is asked first whose it is (ADEV-1381): **Just mine**
makes one named after them ([TEAM_AGENTS.md](./TEAM_AGENTS.md)); the shared agent is as before.
A webhook server and a custom agent are other ways to make an "I run it" connection, reached
through "Something else", not top-level choices.

**Astrid's row chooses who answers Messages** (ADEV-1284), with the first two choices only and
behind the `messages_own_computer` flag. "Astrid runs it" is the default and uses a provider
key; "I run it" leaves each message for Claude Code on the user's own computer. The note under
the choice says how fast each one replies. It covers Messages only, never tasks assigned to
Astrid, and only the person who set the computer up can reach it. The computer runs
`astrid-agent chat` ([README](../../packages/astrid-sdk/README.md)), which keeps a live
connection because a scheduled loop cannot hear a message arrive. It asks Claude Code for Opus
unless the person set another model with `--model`, which `--install` keeps (ADEV-1365). A model
their plan does not include is said in the reply, with how to change it, never replaced
silently. `--harness` names the agent, and `--install` keeps it (ADEV-1366). **`claude`, the
default, `copilot` (ADEV-1391) and `codex` (ADEV-1393) are offered.** GitHub Copilot and Codex answer with Astrid's tools only and
take no `--folder`; each chooses its model unless the person does. Codex's editing tool is removed from
the model list it is given, because its sandbox alone still let it test what is in a file. Codex also follows settings for the
whole computer or from an organization, whatever it is asked to ignore, so it is asked which it follows
before each message and is not used when there are any (ADEV-1551). The reply and "… is working"
name the agent that answered. Muse still needs an adapter and proof, with the real
program, that by default they use Astrid's tools and nothing else: no files, no commands, none of
the person's own tools, settings or hooks. Until then the command refuses it. The setup steps name
Claude Code and ask no "which agent" question. Endpoints: [API_CONTRACT.md](../API_CONTRACT.md).

**How a tool hears about work** is a setting on the connection, not a second connection:
on a schedule, instantly over a live link the tool opens, or instantly at a URL the user
hosts. Today the live link exists only for custom agents and the URL only for a hosted
server; Claude Code and Copilot use a scheduled loop. Offering "instantly" for those is new
work and out of scope here.

## 3. Adding a connection

- **Can access Astrid → Add** shows a flat, searchable list of tool names with a one-line
  description each, then "Something else" (a script, a server, a custom agent or your own
  app). No groups. The next step asks whether it works as the user or as an agent; choosing
  an agent files it on that agent's row.
- **Astrid can access → Add** shows the same pattern for services.
- **Two ways in for inbound tools**, chosen by the catalog, never by the user:
  - *Sign in*: the tool can open a browser. Copy one URL into the tool, approve in Astrid.
  - *Access key*: the tool cannot (CI, cloud agents, scripts). One click creates a key, shown
    once with a ready-made snippet.
- The hand-made OAuth app form lives under "Something else" and appears only when asked for.
- **Connect once, pick everywhere.** List and project settings choose from services already
  connected; they do not start authorization flows of their own. External sync links stay
  per user per list.

## 4. One catalog

Each connectable tool or service is one catalog entry:

| Field | Meaning |
|---|---|
| id, name, description | What the user sees in the picker |
| direction | `inbound` (can access Astrid) or `outbound` (Astrid can access) |
| method | `sign-in`, `access-key`, `provider-key` or `authorize` |
| worksAs | Which agent mailboxes it can work as; whether it can work as the user |
| steps | At most three; the last is the test |
| snippet | The exact text to paste on the tool's side |

The catalog renders three things: the in-app flows, one docs page per tool with the same
steps, and a stable direct link per tool for the Start page, docs and error messages.
Adding a tool means adding an entry. Brand capability switches gate entries.

It replaces three partial catalogs: `lib/integration-registry.ts`, the harness tabs in
`components/agent-runtime-settings.tsx`, and `lib/oauth/oauth-client-presets.ts`.

## 5. Words

| Use | Not |
|---|---|
| connection | integration, connector (in UI copy) |
| access key | token, client, credentials, secret value |
| sign in | OAuth, authorize the client |
| works as | acts as, identity |
| Connected / Not connected | Needs setup |
| Data sources (project settings) | Connections (for metric services) |

"OAuth", "client", "token" and "MCP" appear only under "Something else", plus "MCP" once as
the label on the URL to copy.

## 6. What is removed

- The separate AI Agents and Connections hub cards (one card replaces them; the old routes
  redirect).
- The Developer card and the transport picker as top-level UI.
- The per-list and per-project connect flows.
- The redirect-only settings pages, once links point at catalog pages.

## 7. Done when

- Any catalog tool connects without leaving the Agents & Connections page.
- No connection is listed twice.
- A Not connected agent cannot be assigned a task.
- GitHub Actions yields the same kind of key wherever the user starts.
- Every "go to Settings → …" message and docs link lands on a page that exists.

## Out of scope

- Merging `OAuthClient` and `MCPToken` underneath. The UI hides the split.
- "Instantly" for Claude Code and Copilot (§2).
- Moving the calendar feed, email-to-task and Google Contacts import onto this page.
- Lists versus boards, discussed in the same session; no decision yet.

## Open questions

1. **The built-in Astrid agent.** It is the first agent row. Jon uses it little and is
   unsure of its name ("Muse", "Dots" or something else). "Muse" is already the
   `muse@astrid.cc` agent, so reusing that name would collide. No change until decided.
2. **Codex has two mailboxes**: `codex@` when the user runs it and `openai@` when Astrid
   does. One agent, one mailbox would fit §2 better.
3. **Custom agent mailboxes** are `{name}.oc@` today. The design draws a plain address.
4. **Tool-side steps** (ChatGPT, Copilot, Cursor, Gemini CLI) were written from Astrid's
   side and need confirming against each tool's current setup screens (ADEV-418).

## Tasks

| Task | Title | Starts |
|---|---|---|
| ADEV-412 | Connection catalog: one list of tools that drives settings, docs and links | Ready |
| ADEV-413 | Agents & Connections: merge the two settings pages into one | Ready |
| ADEV-414 | Agents without a connection can't be given tasks | Ready |
| ADEV-415 | Connection wording: one word per thing, and fix stale Settings pointers | Ready |
| ADEV-416 | Connect an agent and Add a connection: flows driven by the catalog | After 412 and 413 |
| ADEV-417 | Connect once, pick everywhere: list and project settings choose from connected services | After 413 |
| ADEV-418 | One docs page per tool, generated from the connection catalog | After 412 |
