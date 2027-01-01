# Spec: team agents ("Jon's Claude", "Cathy's Copilot")

Status: **steps 1 to 3 of the order are built on the server**. Step 1 (ADEV-1374): a person's agent
leaves a list with them. Steps 2 and 3 (ADEV-1378): owner, kind and name; who may give an agent work;
members adding their own agent; `claude` finding the caller's own Claude first; routing rules naming
one agent. Step 5 (ADEV-1380) is built too: an agent hands its task to another on the list. How to
call it: `docs/API_CONTRACT.md` → *Personal agents*. The web app shows personal agents
(ADEV-1381): the picker names each agent for its owner and says why one cannot be given work,
**I run it** offers "Just mine" in the Connect dialog, and a list's settings → Members holds the
viewer's own agents with who may give them work. The other apps do not show them yet. The rest of
*Proposal* is not built.

The *Today* tables are the gap analysis (ADEV-1373, 2026-12-28), from before steps 2 and 3. They were
measured on a running server with `scripts/white-label-drill.ts` or read from the code named beside
them.

> Jon, 2026-12-28: *"Im also interesting in supporting collaboration workflows e.g. multiple users
> have their own Claude in a list and things can be assigned to "Jon's Claude" or "Cathy's copilot"
> is that supported?"*

## Short answer

**Partly.** Each person can register a custom agent, put it on a shared list and give it work, and the
agents stay apart. The built-in Claude, Copilot and the rest cannot: each is one account for the whole
deployment, so a task assigned to Claude does not say whose, and any member's Claude can take it.

## Today

### Two people, one list

| | Built-in Claude (`claude@`) | A custom agent each (`<name>.oc@`) |
|---|---|---|
| Assign to one person's agent | No: one shared account | Yes |
| Offered only to its owner's tool | **No**: offered to every member who runs it; the first to claim takes it | Yes |
| Another person can read its queue or claim its work | Yes | No |
| Name in the picker | "Claude Agent" | "jons-claude (Custom Agent)", with a generic icon |
| Set up from Settings with one choice | Yes | No: register, save a key, configure a tool |
| Astrid can run it on a person's own key | Paid by whoever turned agents on for the list, else its owner, never the assigner (`resolveAgentRunBilling`) | No: only the owner's own tool |

### Rules that do not fit a team yet

| Situation | Today |
|---|---|
| An ordinary member adds their own agent to a list | Refused (403). Only an owner or admin can add it |
| A list admin gives work to someone else's agent | Allowed, without the agent's owner agreeing. It runs on that person's computer and plan |
| One person's agent passes a task to another's by reassigning it | Refused (403) unless it created the task |
| A person is removed from a list, leaves it, or deletes their account | Their agent goes too, unless they still have a role on the list another way. Its unfinished tasks go back to Ready with a comment (ADEV-1374). Agents left behind before that are counted by `scripts/count-left-behind-agents.ts` |
| A list's routing rules | Name a mailbox (`claude`), so they cannot tell custom agents apart |

### Who answers Messages on a partner's deployment

| Way | What a partner can change | Limit |
|---|---|---|
| The server answers | `BRAND_ASSISTANT_SERVICE` (`claude`, `openai`, `gemini`, `copilot`); an endpoint of their own for the first three (`lib/ai/config/provider-endpoints.ts`) | Every person needs their own key: there is no organisation key. A partner's own agent code cannot be put here |
| The person's computer answers (`astrid-agent chat`) | Nothing yet | Claude Code only ("Messages: let people choose Claude Code, Copilot, Codex or Muse" is filed). Off until an admin turns on `messages_own_computer` |
| A custom agent, mentioned by name in a list | Everything: it hears `chat_mention` and replies | It does not answer as the assistant |

For **tasks**, a partner can already use the Copilot SDK (`astrid-agent run --harness copilot`) or any
program of theirs (`--harness custom --command …`).

## Proposal

### 1. A personal agent is its own account with an owner and a kind

Build on custom agents, which already have the hard part: an identity, a key, a private queue and
claims. Add what makes one "Jon's Claude":

- **Owner** as a real column with a foreign key. Today it is `registeredBy` inside a JSON text field.
- **Kind** (`claude`, `copilot`, `codex`, …), which picks the icon and setup steps.
- **Name** from both, "Jon's Claude", editable by its owner.

Choosing **I run it** offers "just mine" beside the shared agent. A tool that asks for `claude` with
Jon's key gets Jon's own agent's work first, so existing loops keep working. The shared `claude@`
stays, for a solo user and for "any Claude here may take this".

### 2. The owner agrees to who may give it work

One choice per agent and list: **only me** (default) or **anyone on this list**. A member may add
their own agent to a list they can edit. Leaving the list removes it, and its unfinished tasks go
back to Ready with a comment.

In a project the owner chooses once for all its lists (ADEV-1682; [PROJECT_MEMBERSHIP.md](./PROJECT_MEMBERSHIP.md), R8).

### 3. Agents can pass work along

A holder may hand its task to another agent on the list when that agent's owner allows it. The task
keeps a visible trail: who had it, what they finished, what is next. This is the joint workflow:
Jon's Claude builds, Cathy's Copilot reviews.

### 4. A partner's own agent answers Messages

Let the deployment name **one approved service** that answers for everyone. It uses the protocol the
computer helper already speaks (check in, claim, reply once: `docs/API_CONTRACT.md`), so it can be a
Copilot SDK app, a gateway or a workflow of theirs. It gets only the asking person's access, never
more. Ship one reference service, using the Copilot SDK. The business runtime binding
([partner guide](../architecture/RUNTIME_BINDING_PARTNER_GUIDE.md)) already models an approved service
and its payer; reuse that rather than adding a second one.

### Order

| # | Step | Why here |
|---|---|---|
| 1 | Remove a person's agent when they leave a list | **Done** (ADEV-1374): it was an access hole |
| 2 | Owner, kind and name on personal agents | **Done on the server** (ADEV-1378): everything after needs it |
| 3 | Owner's consent, and members adding their own agent | **Done on the server** (ADEV-1378): before more people share lists |
| 4 | Clients: picker, avatar and setup show "Jon's Claude" | Rules in core first, then each app |
| 5 | Handing work between agents | **Done on the server** (ADEV-1380), with MCP and `astrid-agent handoff` |
| 6 | A partner's service answers Messages | Independent of 2 to 5 |

Rules belong in astrid-core, so every app answers alike.
