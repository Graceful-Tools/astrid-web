# @gracefultools/astrid-sdk

The Astrid agent runner: the `astrid-agent` command that a scheduler or a CI job
runs to check for work, claim it and give it back, plus the typed REST client
that command is built on.

It is **not** a library for building agents. Your agent is whatever harness you
already run (Claude Code, Copilot CLI, Codex, your own service). This package
answers three questions around it: is there work, is it mine, and what happens
if the run dies.

## Install

```bash
npm install -g @gracefultools/astrid-sdk     # puts astrid-agent on PATH
# or, in a CI step:
npx -p @gracefultools/astrid-sdk astrid-agent queue --agent claude
```

Node 18 or later.

## Credentials

Read from the environment and never printed:

| Variable | Meaning |
|---|---|
| `ASTRID_TOKEN` | An agent-bound token (`astrid_mcp_…` or an agent consent token), sent as `Authorization: Bearer`. Preferred. Writes are signed as that agent, and the claim route knows which agent is claiming. |
| `ASTRID_CLIENT_ID`, `ASTRID_CLIENT_SECRET` | OAuth client credentials, exchanged for a one-hour token and sent as `X-OAuth-Token`. `ASTRID_OAUTH_CLIENT_ID` and `ASTRID_OAUTH_CLIENT_SECRET` work too. |
| `ASTRID_API_URL` | Server origin. Default `https://www.astrid.cc`. `--origin` overrides it. |

## The command

Exit codes are the interface, so a shell `if` or a workflow `if:` can branch on them.

### `astrid-agent queue`

```bash
astrid-agent queue --agent <mailbox> [--list <listId>] [--include-unassigned] \
                   [--seen <file> [--write-seen]]
```

Reads `GET /api/v1/agent-queue` and decides whether a run should start.

| Exit | Meaning |
|---|---|
| 0 | There is work: a Ready task, or a reply nobody has answered that this runner has not already woken for. Start a run. |
| 3 | Nothing to do. Skip this tick. |
| 1 | Could not tell (network, auth, server error). **Never treat this as idle.** |

stdout is one JSON document (`work`, `reason`, `summary`, `wakeKeys`, `snapshot`),
so you can pipe it to `jq`. The one-line `QUEUE:` summary goes to stderr.

Waking is bounded. `--seen <file>` holds the reply keys that have already woken
a run, and a key in that file does not wake another. `--write-seen` saves the
current keys after the decision. Ready tasks are never muted this way: a Ready
task stays work until someone moves it.

### `astrid-agent claim <taskId>`

```bash
astrid-agent claim <taskId> [--agent <mailbox>] [--resume] [--lease-seconds <n>]
astrid-agent claim <taskId> --fixall [--agent <mailbox>] [--list <listId>]
```

An atomic claim through `POST /api/v1/tasks/:id/claim`
([contract](https://github.com/Graceful-Tools/astrid-web/blob/main/docs/AGENT_CLAIM_API.md)),
on any board. The claim holds a lease (15 minutes, or `--lease-seconds` from 60
to 3600): run `astrid-agent heartbeat` while you work, or the task returns to
Ready. With client credentials, `--agent` names the agent you claim for.
`--resume` checks that a Doing claim still belongs to you after a restart.
`--fixall` claims through `/claim-fixall` instead: that route serves Astrid's
own scheduled loops on its allowlisted boards and accepts client credentials.
If `ASTRID_FIXALL_CLAIMS_FILE` is set, each claimed id is appended to it, so the
runner can release leftover claims after the run.

| Exit | Meaning |
|---|---|
| 0 | Claimed (or, with `--resume`, still yours). Start the task. |
| 2 | Another worker has it, or it is no longer Ready. Move on to the next task. |
| 1 | Error, including a server too old to have the claim API. |

A claim that answers `already_yours` exits 2: another worker on the same mailbox
holds the task.

### `astrid-agent heartbeat <taskId>`

```bash
astrid-agent heartbeat <taskId> [--agent <mailbox>] [--lease-seconds <n>]
```

Renews your claim lease. Send it every few minutes while working. Exit 0
renewed; 2 the claim is gone (the lease expired and the task went back to
Ready, or someone else holds it), so stop work; 1 error.

### `astrid-agent release <taskId>`

```bash
astrid-agent release <taskId> [--agent <mailbox>] [--comment <text>]
```

Gives a Doing claim back: the task returns to Ready and this agent is
unassigned. `--comment` posts the reason first. Exit 0 released, 2 not your
Doing claim, 1 error.

### `astrid-agent handoff <taskId>`

```bash
astrid-agent handoff <taskId> --to <agent> --finished <text> --next <text> [--agent <mailbox>] [--worker <id>]
```

Hands a task you hold to another agent on its list, such as a reviewer. Your claim ends, the task is
Ready for that agent, and a comment says what you finished and what is next. `--to` is the agent's
address, the part before the `@`, or its id. Exit 0 handed over; 2 not your Doing claim; 1 refused
(the agent's owner takes no work from you, or it is not on the list) or error. When agents have
passed a task on four times with no person stepping in, it goes to a person: exit 0, `NEEDS_PERSON`.

### `astrid-agent run`

```bash
astrid-agent run --agent <mailbox> [--list <listId>] [--task <taskId>] [--include-unassigned] \
                 [--harness claude|codex|copilot|custom] [--command <shell command>] [--lease-seconds <n>] \
                 [--fixall]
```

One call for a whole run: reads the queue, claims the first task a peer has not
taken, starts the harness with the task as its prompt (preceded by the task's list instructions
and project goals from the queue, each already wrapped as untrusted guidance by the server; with
`--task` the queue is not read, so neither is included), renews the claim lease
every third of the lease while it works (every 20 seconds while a person's comment on the
task waits for the agent, so their apps show it working), and, if the harness fails, comments the
reason and releases the claim so the next run can take the task.

`--harness` is a setting (default `claude`): `claude -p`, `codex exec`,
`copilot -p`, or `custom` with `--command`, which runs through a shell and reads
`ASTRID_TASK_ID`, `ASTRID_TASK_IDENTIFIER`, `ASTRID_TASK_TITLE`,
`ASTRID_TASK_PROMPT` and `ASTRID_AGENT` from its environment.

**`--harness copilot` runs a Copilot SDK session** (`@microsoft/copilot-sdk`, pinned
exactly; ADEV-237), not `copilot -p`: one session per claimed task, from the same prompt.
The only tool is Astrid's MCP server (`node mcp/astrid-mcp-launch.js` in the working
directory, with the `ASTRID_*` variables), and a permission handler approves reads, writes
and shell commands inside the working directory and refuses everything else, the network
included. SDK events count as activity: a session silent for a whole lease is not
heartbeated, so its claim lapses. A failure is released with the SDK's own error text. If
the SDK cannot load, start or create the session, the runner logs `COPILOT_SDK: could not
start` and spawns `copilot -p` instead. The SDK needs Node `^20.19.0 || >=22.12.0` and
brings the Copilot runtime, so it is imported only from here, never from `app/` or `lib/`.

`--fixall` claims through `claim-fixall`, the route that client credentials can
use (the generic claim route answers them `forbidden`; an agent-bound
`ASTRID_TOKEN` does not need it). A fixall claim carries no lease, so no
heartbeat is sent. Each claim is appended to `ASTRID_FIXALL_CLAIMS_FILE` when
that is set, and a failed task is commented on but left for the caller's own
release step, as Astrid's cloud worker does.

| Exit | Meaning |
|---|---|
| 0 | The harness finished. |
| 3 | Nothing to claim. |
| 2 | The claim was lost mid-run (the lease lapsed); the harness was stopped. |
| 1 | The harness failed (the task was released), or an error. |

### `astrid-agent status`

```bash
astrid-agent status --agent <mailbox> [--list <listId>] [--include-unassigned]
```

Prints `{ mode, queued, attention, snapshot }` as JSON.

### `astrid-agent chat`

```bash
astrid-agent chat --install                                  # Mac, Windows: start now and at every sign-in
astrid-agent chat --install --model sonnet                   # the same, with another model
astrid-agent chat --install --harness copilot                # the same, with GitHub Copilot
astrid-agent chat --install --harness codex                  # the same, with Codex
astrid-agent chat --install --claude-token                   # the same, with a Claude token that lasts a year
astrid-agent chat --status | --uninstall
astrid-agent chat [--harness claude|copilot|codex] [--model <name>] [--folder <path> [--allow-commands]]   # run in this window
```

Answers your Astrid Messages with the Claude Code, GitHub Copilot or Codex on this computer, when
"I run it" is chosen for Messages. You sign in to that agent yourself; this command never
sees, asks for or stores that sign-in, unless you choose to give it a Claude token with
`--claude-token` (below). Needs Node 20.3 or later.

- **The key.** The first time, it asks for an Astrid client ID and secret and keeps
  them in a file only you can read. The variables above work too.
- **When it answers.** At once over a live connection, or within 45 seconds without
  one. Messages sent while the computer was off are answered when it is back.
- **One reply per message**, also after a crash or with two computers.
- **When an answer fails**, it is tried once more, unless the agent may already have changed
  something. Then nothing is repeated, and the reply asks you to check your tasks.
- **It remembers.** Each conversation has its own session with the agent. If that cannot
  be resumed, a new one starts.
- **The agent.** `--harness` names it, with the names `run` uses: `claude`, the default,
  `copilot` or `codex`. `--install` keeps the agent and its model until you change them or `--uninstall`.
  Each agent has its own default model and its own conversations, so a model chosen for one is
  never passed to another. The reply and "… is working" name the agent that answered.
  - `muse` is refused here. An agent is added once the real program is shown to use Astrid's tools and nothing else by default. The flags the
    task loops use allow far more than a chat may.
  - To add one, write an adapter for the interface in `src/chat-harness.ts`.
- **On a computer someone else manages.** Settings for the whole computer, from device management or
  from your organization, apply whatever this helper asks for. They can run a program on every
  message, add tools or add instructions. So the agent is asked what it follows before each
  message. If any of it is not the helper's, the message is not sent to it, and the reply says so.
  This is for any such setting, also a harmless one. Before 1.6.2 only Codex was checked.
  - **Claude Code:** `managed-settings.json`, `managed-settings.d`, `managed-mcp.json`, `CLAUDE.md` and
    `.claude` in `/Library/Application Support/ClaudeCode` (Mac), `/etc/claude-code` (Linux) or
    `C:\Program Files\ClaudeCode` (Windows), device management, and settings from your Claude
    organization. If those last do not load, the message is not sent either. Asking starts Claude
    Code, so an administrator's hook for that runs, without your message.
  - **GitHub Copilot:** `managed-settings.json`, device management, settings from your GitHub
    organization, and hooks in `/etc/github-copilot/policy.d`, or on Windows
    `%ProgramData%\GitHub\Copilot\policy.d` and `HKLM\Software\Policies\GitHub\Copilot`.
  - **Codex:** see below.
  - Tried on a Mac with Claude Code 2.1.358 and Copilot SDK 2.0.4; not yet on Windows or Linux.
- **GitHub Copilot.** You need a Copilot plan. Nothing else has to be installed: this package
  brings Copilot's own program with it.
  - Sign in with GitHub's command line, `gh auth login`. Copilot finds that sign-in by itself. A
    sign-in made only with `copilot login` may not be found, because Copilot does not open the
    system's password store when it is limited this way.
  - It gets Astrid's tools and nothing else: no files, no commands, no web pages, and none of your
    own Copilot instructions, hooks or MCP servers. `--folder` and `--allow-commands` are refused.
    Before 1.6.2 it could also search the web and read GitHub with your sign-in: use 1.6.2 or later.
  - The model is `auto`, which lets Copilot choose, unless you name one your plan includes.
- **Codex.** Install it (`npm install -g @openai/codex`) and sign in with `codex login`. It uses your
  ChatGPT plan. Tried with version 0.180.0 on a Mac; not yet on Windows.
  - It gets Astrid's tools and nothing else: no files, no commands, no web pages, and none of your
    own Codex settings, `AGENTS.md`, skills, hooks or MCP servers. `--folder` and
    `--allow-commands` are refused.
  - **Not on a computer where Codex is managed.** Settings for the whole computer (`/etc/codex`,
    or `%ProgramData%\OpenAI\Codex` on Windows), from device management or from your organization
    apply whatever this helper asks for, and can add tools. Codex is asked what it follows before
    each message. If any of it is not the helper's, the message is not sent to Codex, and the
    reply says so. Version 1.6.0 did not check this: use 1.6.1 or later.
  - The helper gives Codex a folder of its own and makes a symbolic link in it to your sign-in
    file, so there is one sign-in. It never reads that file. On Windows the link needs Developer
    Mode; without it the reply says so. `--uninstall` removes the link, not your sign-in. If Codex keeps your sign-in in the system's password
    store instead of `~/.codex/auth.json`, the reply says that Codex is not signed in.
  - Every optional feature Codex lists is switched off, so one that a later version adds is off
    too. A version that cannot be limited this way is not used, and the reply says so.
  - The model is `auto`, the first one Codex offers, unless you name another.
- **Claude Code's model.** Opus, unless you choose another with `--model`: a Claude Code alias such as
  `opus` or `sonnet`, which follows new versions, or a full model name. Opus reasons better;
  Sonnet is usually quicker and uses less of your plan's limit. The model in your own Claude
  Code settings is not used here.
  - To change it, run `--install --model sonnet`. It does not ask for the key again, and the
    choice is kept across restarts and later `--install` runs until you change it or
    `--uninstall`. If you set it up with `--folder`, add that again too.
  - Without `--install`, `--model` applies to that window only.
  - If your plan does not include the model, the reply says so and how to change it. Claude Code
    does not switch to another one by itself. If your organization's rules replace the model,
    the reply names the one that answered.
- **Claude Code's sign-in.** Its own login, unless you choose otherwise. When that login ends, the
  reply asks you to sign in again. For a computer that answers on its own, you can use a token that
  lasts a year instead (1.7.0 or later):
  1. Run `claude setup-token` and copy the token it prints. It needs a Claude subscription.
  2. Run `astrid-agent chat --install --claude-token` and paste it. It is hidden while you paste.
     If you set it up with `--folder`, add that again too.
  - It is kept beside the Astrid key, in a file only you can read, and given to Claude Code as
    `CLAUDE_CODE_OAUTH_TOKEN`. It is never an argument, and is taken out of the log and the replies.
  - Later `--install` runs keep it. When it expires or is refused, the reply says how to replace it.
  - `--install --no-claude-token` deletes it from this computer and goes back to Claude Code's own
    login. `--uninstall` deletes it too. Neither cancels the token itself.
  - `--status` says when a saved token is in use.
- **What it is told.** Your name in Astrid, today's date and this computer's time zone, so
  "what is due today?" needs no explaining.
- **What Claude Code may do.** By default it can use Astrid's tools and nothing else:
  no files, no commands, and none of your own hooks, settings or other MCP servers.
  `--folder` lets it read and change files in one folder. `--allow-commands` also lets
  it run commands, which can reach **beyond** that folder, including the saved key and Claude token.
  Text other people wrote in your lists can influence it, so allow commands only if
  you trust everyone in them. Anything else is denied, and the reply says so.
- **Starting at sign-in** works on a Mac and on Windows, where it needs no administrator
  rights and leaves no window open. On Linux, leave the window open.

`--status` names the agent and the model, and exits 0 when running and 3 when not. The log is `~/Library/Logs/astrid-chat.log`
on a Mac and `%LOCALAPPDATA%\Astrid\chat\astrid-chat.log` on Windows.

### Example: a GitHub Actions gate

```yaml
- name: Is there work?
  id: queue
  env:
    ASTRID_TOKEN: ${{ secrets.ASTRID_CLAUDE_MCP_TOKEN }}
  run: |
    set +e
    npx -y -p @gracefultools/astrid-sdk@1 astrid-agent queue --agent claude > queue.json
    code=$?
    case $code in
      0) echo "has-work=true" >> "$GITHUB_OUTPUT" ;;
      3) echo "has-work=false" >> "$GITHUB_OUTPUT" ;;
      *) exit 1 ;;   # could not tell: fail loudly, never skip silently
    esac
```

## The client

```ts
import { AstridClient } from '@gracefultools/astrid-sdk'

const astrid = new AstridClient({ auth: { token: process.env.ASTRID_TOKEN! } })

const snapshot = await astrid.getQueue({ agent: 'claude', listId })
for (const task of snapshot.queue) {
  const claim = await astrid.claimTask(task.id, { action: 'claim' })
  if (claim.outcome !== 'claimed') continue
  // ...run your harness...
  await astrid.addComment(task.id, 'Done: ...')
}
```

| Method | Endpoint |
|---|---|
| `getQueue({ agent, listId?, includeUnassigned? })` | `GET /api/v1/agent-queue` |
| `claimTask(id, { action, agentMailbox?, leaseSeconds? })` | `POST /api/v1/tasks/:id/claim`. Returns every documented outcome; `outcome: 'unavailable'` when the route is absent. |
| `heartbeatTask(id, { agentMailbox?, leaseSeconds? })` | the same route, `action: 'heartbeat'`; `outcome: 'renewed'` means keep going |
| `releaseTask(id, agentMailbox?)` | the same route, `action: 'release'` |
| `handOffTask(id, { toAgent, finished, next, agentMailbox?, workerId? })` | `POST /api/v1/tasks/:id/handoff` |
| `claimFixallTask(id, { action, agent?, listId?, commentWatermark? })` | `POST /api/v1/tasks/:id/claim-fixall` |
| `getTask(id)`, `getComments(id)` | `GET /api/v1/tasks/:id`, `…/comments` |
| `addComment(id, content, { aiAgentId? })` | `POST /api/v1/tasks/:id/comments` |
| `setStatus(id, statusRole)` | `PUT /api/v1/tasks/:id` |
| `handBack(id, personId)` | `PUT /api/v1/tasks/:id` with `{ statusRole: null, assigneeId }`: back to that person's Inbox |

A refused request throws `AstridApiError`, with `status` and the server's reason.
`decideQueueVerdict` and `wakeKeys` are exported too: they hold the wake rule
that `astrid-agent queue` applies.

## Upgrading from 0.x

1.0.0 removes the library half of the package:

| Removed | Replacement |
|---|---|
| `AstridChannel`, `SSEClient`, `ChannelRestClient`, `ChannelOAuthClient`, `SessionMapper`, message formatters | Moved to `@gracefultools/openclaw-astrid-channel`, which was their only user. |
| `AstridOAuthClient` | `AstridClient`. Its `claimTask` returns `{ status, outcome, task }`. |
| `deployToVercel`, `isVercelConfigured` | None. Deploy with your own tooling. |
| `loadAstridConfig`, `getAgentWorkflowConfig`, `.astrid.config.json` templates, platform detection | None. These belonged to the removed built-in executors. |
| `AI_AGENT_CONFIG`, `getAgentModel` and the agent registry | None. Ask the server (`/api/v1/users/me/available-agents`). |
| Executor types (`CodeGenerationRequest`, `ImplementationPlan`, …) | None. |

0.8.x stays on npm for anyone who still needs it (`npm install @gracefultools/astrid-sdk@0.8`).

## License

MIT
