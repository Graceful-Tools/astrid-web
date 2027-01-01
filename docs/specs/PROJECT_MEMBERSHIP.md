# Spec: project membership

Status: **decided; steps 1 to 4 built, behind the flag** (ADEV-1578, 2026-12-30; ADEV-1581 and ADEV-1582, 2026-12-31). The order of work and its tasks are at the end.

> Jon, 2026-12-30: *"project admins / owners / members are inherited by a list. But you [can] still add
> additional members to a list that don't have access to the rest of the project"*, then *"Let's spec
> this out more fully and establish the Tasks. Including full test cases for access control and start
> by building for web, iOS and Mac and of course API/MCP. Once it is good, we can add other interfaces
> based on the common core"*.

## In short

- **People in a project are on every list in it**, including lists added later.
- **A list can also have people of its own.** They see that list and no other.
- **The higher role wins** when someone has both.

| Person | Added to | Sees |
|---|---|---|
| Cathy | the project, as a member | Design, Launch and Budget |
| Sam, a contractor | only the Design list | Design |

## Today

The access rule already works this way (`docs/PRODUCT_CONTRACT.md` §1, core's `access_in`, web's
`getUserRoleInList`). `ProjectMember` has existed since projects did. What is missing:

1. **Nobody can be added.** The only member the app ever creates is the project's owner. No route, MCP
   tool or screen adds anyone; the tests write the row straight to the database.
2. **The Membership tab does not show project people**, and `GET /api/v1/lists/:id/members` does not
   return them.
3. **Many server paths looked only at the list's own seats**, so a project member could open a list but
   not take full part in it. ADEV-1580 fixed these, and the ones listed to check: they all ask
   `lib/list-people.ts` now. As read from the code on 2026-12-30:

| Path | What a project member would meet |
|---|---|
| `assigneeCanBeAssigned` (`lib/task-assignee.ts`) | Cannot be assigned a task |
| `canAccessChatChannel` (`lib/chat-access.ts`) | Refused the list's Messages: the project is loaded without its members |
| `getChatChannelRecipients` | No live Messages |
| `commentAudience` (`lib/comment-permissions.ts`) | Misses comments, unless they created the task or are assigned it |
| `getListMemberIds` (`lib/list-member-utils.ts`) | Misses live list and task updates |
| `audienceForTask`, `audienceForList` (`lib/deletion-log.ts`) | Deleted tasks and lists stay on their device |
| `resolveSearchListIds` (`lib/user-search-scope.ts`) | People search ignores the list |

**To check in the same way:** `lib/reminder-service.ts`, `lib/webhooks/task-assignment-notifier.ts`,
`lib/shortcode-target-access.ts`, `lib/agent-queue.ts`, `lib/astrid-reply.ts`,
`lib/list-manual-order.ts`, `lib/redis.ts`, `app/api/mcp/operations/handlers/*`, and the v1 routes for
contacts, data export, invitations, uploads and secure files.

## The rules

**R1. Roles in a project** are owner, admin and member. There is one owner. There is no read-only
project role.

**R2. Role on a list** is the higher of the person's seat on the list and their project role. A project
owner or admin is an **admin** on every list. Only the list's own owner is its owner, so only they can
delete it.

**R3. Who may manage project people**

| Action | Project owner | Project admin | Project member | On one list only | Stranger |
|---|---|---|---|---|---|
| See the project's people | ✅ | ✅ | ✅ | only as people on their list (R9) | ⛔ |
| Add or invite someone, as member or admin | ✅ | ✅ | ⛔ | ⛔ | ⛔ |
| Change someone's role | ✅ | ✅ | ⛔ | ⛔ | ⛔ |
| Remove someone else | ✅ | ✅ | ⛔ | ⛔ | ⛔ |
| Leave | ⛔ | ✅ | ✅ | – | – |
| Add or remove a shared agent (R8) | ✅ | ✅ | ⛔ | ⛔ | ⛔ |
| Add their own agent | ✅ | ✅ | ✅ | ⛔ | ⛔ |
| Add somebody else's agent | ⛔ | ⛔ | ⛔ | ⛔ | ⛔ |
| Remove a personal agent | ✅ | ✅ | only their own | ⛔ | ⛔ |

Nobody can remove the owner or change their role. The project always has an owner, so there is no
"last admin" case.

**R4. A list's own people.** The list's owner and admins manage them, and a project owner or admin
counts as a list admin here (R2).
- **A project person, or an agent in the project, can't be taken off one list.** The app says to remove
  them from the project.
- **A project member can be made admin of one list.** That gives them a seat of their own on it.
  Setting them back to member removes that seat.
- **Nobody who manages a list only through its project gives themselves a seat on it** (ADEV-1592):
  not by adding or inviting themselves, not by raising a seat they have to admin, and not by making
  their own agent an admin. 403 `OWN_SEAT_VIA_PROJECT`. Otherwise M6 would stop nobody. The list's
  owner, or an admin with a seat, can still give them one.
- **A personal agent in the project is made admin of a list only where its owner owns the list, or is an
  admin by a seat of their own** (ADEV-1682), whoever asks. Its key is in its owner's hands, so anything
  more would be a seat for them. Core leaves the choice out (`listRoleChoices` is empty); the server must refuse it too.
- **Two project admins can seat each other, and that is accepted.** It takes a second person the
  project trusts as an admin (or a second account), the list's owner sees the new admin in the roster
  and keeps the list, and no task is lost. Stopping it would mean no project admin could make anyone
  an admin of one list.

**R5. Removing someone from the project** ends the access it gave, on every list, at once. Seats of
their own stay. The app names those lists first and offers to remove them there too. That second step
covers only lists where the remover may manage people; the rest are named in the answer.

**Their own agents go out of the project with them, in the same step** (R8), and the app names those
too. Somebody removing their own agent may take its own seats as well, on any list.

**R6. Moving a list.** Moving a list into a project gives its people and agents access; moving it out
ends that, and unfinished tasks an agent can no longer reach go back to Ready with a comment.
The app names who gains or loses access before it happens. Who may move a list is unchanged (core
D68: admin of the list itself and of each project involved), with **one change: a list's owner may
always take their own list out**. Without it, somebody whose list is in another person's project could
not stop new project people from reaching it.

**R7. No exceptions to a project.** There is no way to hide a list from some of a project's people. A
list that should be private belongs outside the project.

**R8. Agents join a project the way people do** (ADEV-1682, Jon, 2027-01-01). This rule used to refuse
them. The rules are in core and the server follows them (ADEV-1683); the apps' own screens come after.

- **An agent in a project is on every list in it**, including lists added later. It can be a shared
  agent (Claude, Copilot) or somebody's own.
- **Who adds one is the list rule, applied to the project.** A shared agent: whoever manages the
  project's people. A personal one: its owner, if they are in the project, whatever their role.
  Somebody on only one list can't add theirs to the project. Removing one is open to the same people,
  and a manager may remove a personal agent too.
- **An agent is always a plain member, never a project admin.** Whoever holds its key would be one too.
- **Who may give a personal agent work is chosen once for the project:** *Only me* (the default) or
  *Everyone on the project's lists*, which means everyone who can change tasks on the list in question,
  its guests included. *Only me* means nobody but its owner, whatever their role.
- **A seat of its own on a list keeps its own choice there,** and that one wins. An own seat with
  nothing chosen is *Only me*. When the seat goes, the project's choice applies.
- **No exceptions per list**, as for people (R7).
- **Its access never outlives its owner's.** When the owner leaves the project the agent does too. Seats
  of its own follow today's rule: when a person loses their last way onto a list, their own agents
  leave it (`detachDepartedAgents`).
- **It never gives anyone more access than they have** (R4).
- **An agent whose owner nobody can name is refused**, so an older client can't add one by mistake.

**R9. What someone on one list sees.** They see their list's people, including those there through the
project, so they can assign tasks to them. They see those people's **names and photos, not their
email addresses**. Somebody who is in the project **and** has a seat of their own on that list shows
their address, as list members do today. They see the board's columns, because their list uses them. They do not see the
project's other lists, those lists' tasks or people, or its pending invitations.
`@` in a comment or the list's chat offers the same people, by the same rule (ADEV-1691).

The addresses stay out of everything that carries a person, not only the roster: tasks, comments,
Messages, a list's default assignee, live events, search, exports, MCP and what Astrid is told
before she answers somebody (ADEV-1612) or runs an agent's task herself (ADEV-1613). A person with no name is
shown without one. `lib/project-addresses.ts` holds the rule. A new route that sends people calls
`hideProjectAddresses`; live events already go through it (ADEV-1598). An agent's webhook is judged by
who receives it, and a filter on an address finds only tasks that show it (`assigneeAddressWhere`,
ADEV-1600).

Leaving somebody out can give an address away too. Contact suggestions for a list leave out only people
whose address the caller may see there: nobody for a stranger, and for a guest the list's own people,
not the project's (`lib/contact-exclusions.ts`, ADEV-1596).

**A task on two lists** tells each reader only about the lists they could open themselves, whether or not
either list is in a project (ADEV-1623). The other list's name, id, instructions and people are left out
of everything R9 names, and a comment Astrid wrote about it says "another list".
Search by list name finds only tasks on lists they can open, so it cannot confirm the other's name.
`lib/hidden-task-lists.ts` holds the rule, and `hideProjectAddresses` applies it. Two things follow:

- **An edit keeps the lists its author cannot see.** They were not shown them, so sending back `listIds`
  without them does not take the task off (`services/task-updated-lists.ts`).
- **An agent that can open none of a task's lists is told all of them.** It was given the work there
  without a seat, and needs the list's instructions.

**R10. Strangers on a public list** get an empty roster, as today. A project's people are never listed
to them.

**R11. Where it does not apply**
- **GitHub-backed boards:** GitHub decides who is on them. Adding project people or agents is refused.
- **A project that only holds one list's goals** (`goalsOnly`): it is not a group of lists. Adding
  people or agents is refused, and the tab shows only the list's own people.
- **A list outside any project:** nothing changes.

### Unchanged, and worth knowing

A person who created a task, or is assigned it, can open and change that task after losing the list
(`taskMembershipBranches`). That is how leaving a list works today, so leaving a project will work the
same way. Whether it should is a separate decision. The matrix pins it (L7) so it cannot change by accident.

## API

All under Project Mode and the `project_members` feature flag. Errors carry a `code`. Shapes go into
`docs/API_CONTRACT.md` with the code.

| Route | Scope | Does |
|---|---|---|
| `GET /api/v1/projects/:id/members` | `projects:read` | `{ members: [{ user, role }], invitations, canManage }`. `invitations` only for those who may manage |
| `POST /api/v1/projects/:id/members` | `projects:write` | `{ userId \| email, role }`. Adds an account at once; an address without one, or whose account has not verified it, is sent an invitation |
| `PATCH /api/v1/projects/:id/members/:userId` | `projects:write` | `{ role }` |
| `DELETE /api/v1/projects/:id/members/:userId` | `projects:write` | Optional `?alsoFromLists=true`. Returns `stillOnLists` |
| `POST /api/v1/projects/:id/leave` | `projects:write` | Returns `stillOnLists` |
| `PATCH`, `DELETE /api/v1/projects/:id/invitations/:invitationId` | `projects:write` | Change the role, or cancel |

| Refusal | Status and `code` |
|---|---|
| Not in the project | 404, the same answer as a project that does not exist |
| In the project, not allowed to manage | 403 `PROJECT_MEMBERS_FORBIDDEN` |
| Changing or removing the owner; the owner leaving | 409 `PROJECT_OWNER_FIXED` |
| A `userId` the caller shares no list or project with: adding would reveal their name and address | 404 `PERSON_NOT_FOUND`; add them by address |
| Somebody else's agent, or one whose owner is not known | 403 `AGENT_NOT_YOURS` |
| An agent as an admin | 400 `AGENTS_ARE_MEMBERS` |
| GitHub-backed board | 409 `PROJECT_MEMBERS_ON_GITHUB` |
| Goals-only project | 409 `PROJECT_IS_GOALS_ONLY` |
| Over the hourly invitation limit | 429, shared with list invitations |

**Agents** (ADEV-1683)
- `POST` takes an agent's `userId` or address like anybody's.
- `GET /api/v1/projects/:id/members` says `canAddOwnAgent` beside `canManage`.
- An admin seat on a list for a personal agent in the project, where R4 does not allow it: 403
  `AGENT_ADMIN_VIA_PROJECT`.
- Every `user` on a member row says `isAIAgent`, and for a personal agent `agent: { kind, owner, … }`, as
  people search does. Core reads whose it is from there; an agent with no `agent` counts as shared, so a
  personal one must never be sent without it.
- `PATCH /api/v1/custom-agents/agents/:id` takes `projectWorkFrom`, keyed by project id, beside
  `workFrom`, keyed by list id. Only the owner may. `GET /api/v1/custom-agents/agents` gains
  `projects: [{ id, name, workFrom }]` beside `lists`.

**Lists**
- `GET /api/v1/lists/:id/members` gains **`projectMembers`**: `[{ user, projectRole, role }]`, where
  `role` is the effective one. `members` keeps its meaning, so an app that has not been updated never
  offers a Remove button that cannot work. Someone with both appears in both; new clients show them once.
- Removing, or leaving as, someone who is there only through the project: 409 `MEMBER_VIA_PROJECT`.

**Invitations** reuse `Invitation`, which already has `projectId`, with a new type `PROJECT_SHARING`.
Accepting one joins the project. It takes the emailed link and being signed in with the invited
address; it does not mark that address verified, because the inviter may pass the link on. The email and the accept page name the project and say it includes
every list in it.

**Database:** one added enum value, one nullable column (`TaskList.projectJoinedAt`), and
`ProjectMember.agentWorkFrom`, `onlyMe` by default (ADEV-1683). `ProjectMember` exists. Nothing is rewritten.

**Live updates:** `project_member_added`, `project_member_updated` and `project_member_removed` go to
the project's people, to the person affected, **and to every list's owner and own people**, whose
roster and assignee picker change too; their cached lists are cleared. Somebody on one list only is
told about that list alone: never the project's other lists, and never an email address. The affected person also gets each list appearing or
disappearing the way a list seat does today: `listAccessGainedSince` when joining, a deletion record
for that person when leaving. A device that was offline must end up the same. A list that moves into
the project records when (`TaskList.projectJoinedAt`), so an offline device also gets its older tasks
(ADEV-1599).

**Tokens:** `projects:write` starts to allow sharing, as `lists:write` already does for lists. Say so
in the scope's description.

**MCP:** `get_project_members`, `add_project_member`, `update_project_member`,
`remove_project_member`, and `projectMembers` in `get_list_members`. They call the same service as v1,
never their own copy of the rules.

## Screens (web, iPhone, iPad, Mac)

Core decides the groups, the roles and what the viewer may do; each client draws it. It is in two
places, drawn by the same code: **List settings → Members** and **Project settings → Members**.

> Jon, 2027-01-01 (ADEV-1632), after looking for it in project settings: *"Expect to see a members tab
> in projects setting that matches members of lists"*, *"Expect code reuse on the tab and settings"*.
> This reverses "no new tab and no project screen".

- **Project settings → Members** shows the project's own people and its pending invitations, in one
  group with no heading. Adding there is always to the whole project, so it says what that gives and
  does not ask where. Roles, *Remove from the project* and *Leave project* are as in a list. Members is
  the first tab and opens first; name, colour, lists and delete are under **Admin**.
- **The Members tab is one component** for a list and a project (`components/list-membership.tsx`,
  ADEV-1684): the people, the shared agents, then the reader's own agents with who may give them work.
  Astrid-core's `settingsParts` says which of these somebody is shown. Only a list adds privacy.
- **Project settings → Project & Agents** is a list's tab too; see
  [PROJECT_SETTINGS.md](./PROJECT_SETTINGS.md) → *The group dialog*.
- **The project's gear** opens project settings when the project has more than one list, even if the
  board shows only one of them. A project of one list still opens that list's settings.

In a list's settings:

- **Two groups**, when the list is in a project: **From the project** (with its name) and **Only on
  this list**. Outside a project the tab is as today.
- **Each person appears once.** Someone in both is under *From the project*, with "Admin on this list"
  when that seat is higher.
- **Adding someone asks where:** *Only this list* (selected first) or *The whole project*. The second
  is offered only to those allowed (R3), and says: "They'll see every list in *Project*, including
  lists added later."
- **Removing from the project** asks once, and names the lists they stay on, with *Remove from those
  too*.
- **Moving a list in or out** names who gains or loses access: up to three names, then a count.
- **Deleting a project** says how many people lose access to its lists.
- **Leaving** a list you are on through the project offers *Leave project*.
- **Agents** (R8) are in the same two groups, drawn as agents. Adding one asks *Only this list* or *The
  whole project*, the second only where it is allowed. Its owner sees *Who can give it work* once for
  the project, and again on a list where it has a seat of its own. Nobody else sees that setting. An
  agent here through the project offers no removal from one list: "This agent is here through the
  project. Remove it from the project instead." Removing somebody, or leaving, names the agents that
  will leave too.
- **New list in a project:** stop copying the project's people into "Shared with"
  (`hooks/use-add-list-in-project.ts`). They are on it already, and a copied seat would survive their
  removal from the project.

On the web (ADEV-1582) both tabs are `components/list-admin/ProjectRoster.tsx`, and every place that moves
a list or deletes a project asks through `components/projects/AccessChangeConfirm.tsx` or
`MoveIntoProject.tsx`. A move that changes nobody's access is not asked about. A project member made
admin of one list is a tick, "Admin on this list", in their row's menu. A list somebody stays on and
the remover may not take them off is named on its own line, not under *Remove from those too*. The
browser half of the matrix is `e2e/surface-project-people.spec.ts`; accepting an invitation (I1 to I4,
I6) is covered on the server only.

## Core

- `roster(list, project, viewer)`: the two groups, effective roles, and what the viewer may do to each person.
- `project_people_actions(project, viewer)`: R3.
- `access_change(list, from, to)`: who gains and who loses access in a move or a delete.
- `can_move`: the owner exception in R6.
- `access_in` is right for managing a list too. Its note that the server's list routes read only the
  list's own seats is out of date; correct it, with fixture rows.
- Commands and shared strings for all of the above, in every language.

## Access test matrix

Every row is a test. **C** is a core fixture shared by every client, **S** a server test on real
Postgres, **E** a browser or app UI test.

**People in the fixture:** `PO` project owner, `PA` project admin, `PM` project member, `LO` list owner
with no project role, `LA` list admin only, `LM` list member only (the guest), `LV` read-only seat only, `PM+LA`
both, `PM+LV` both, `X` stranger, `AG` an agent. Lists: `L1` private, `L2` its sibling, `L3` public
and copy-only, `L4` public and collaborative, `S` a leftover status list from before board columns stopped
being lists, `L9` outside the project.

### A. Reaching a list (C, S)

| # | Action on `L1` | PO | PA | PM | LO | LA | LM | LV | PM+LA | PM+LV | X |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A1 | Open it and read its tasks | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ⛔ |
| A2 | Add or change a task | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ⛔ | ✅ | ✅ | ⛔ |
| A3 | Be assigned a task | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | as today | ✅ | ✅ | ⛔ |
| A4 | Read and write its Messages | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | as today | ✅ | ✅ | ⛔ |
| A5 | Comment, and open attachments | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | as today | ✅ | ✅ | ⛔ |
| A6 | Change its settings | ✅ | ✅ | ⛔ | ✅ | ✅ | ⛔ | ⛔ | ✅ | ⛔ | ⛔ |
| A7 | Manage its own people | ✅ | ✅ | ⛔ | ✅ | ✅ | ⛔ | ⛔ | ✅ | ⛔ | ⛔ |
| A8 | Delete it | ⛔ | ⛔ | ⛔ | ✅ | ⛔ | ⛔ | ⛔ | ⛔ | ⛔ | ⛔ |

"As today" means: record the present answer first, then hold it.

| # | The rest of the project | PO | PA | PM | LO, LA, LM, LV | X |
|---|---|---|---|---|---|---|
| A9 | Open `L2` | ✅ | ✅ | ✅ | ⛔ | ⛔ |
| A10 | Open a list added to the project later | ✅ | ✅ | ✅ | ⛔ | ⛔ |
| A11 | See the board's columns | ✅ | ✅ | ✅ | ✅ | ⛔ |
| A12 | Open or change a task of `L2` that still sits on `S` | ✅ | ✅ | ✅ | ⛔ | ⛔ |
| A13 | Open `L9` | ⛔ | ⛔ | ⛔ | ⛔ | ⛔ |

| # | Public lists in the project |
|---|---|
| A14 | `PM` edits tasks on `L3` as a member; `X` can only read it |
| A15 | `PM` edits anyone's task on `L4` only as today's collaborative rule allows; `X` adds and edits their own |

### B. Managing project people (C, S)

| # | Case | Expected |
|---|---|---|
| B1 | Each person × see, add, change role, remove, leave | R3's table, every cell |
| B2 | `PA` promotes `PM` to admin, then sets them back | Both allowed |
| B3 | Anyone changes or removes `PO`; `PO` leaves | 409 `PROJECT_OWNER_FIXED` |
| B4 | `LO` or `LA`, with no project role, adds to the project | 404 |
| B5 | Add the same person twice, or at the same moment | One row, no error |
| B6 | Each person × add and remove a shared agent, their own, somebody else's; add one as an admin | R3's agent rows, every cell. Somebody else's: 403 `AGENT_NOT_YOURS`. As an admin: 400 `AGENTS_ARE_MEMBERS` |
| B7 | Add a person or an agent to a GitHub-backed or goals-only project | 409 |
| B8 | A token with only `projects:read` adds someone | 403 |
| B9 | Project Mode or the flag off | Refused; access that already exists is unchanged |
| B10 | `PA` is demoted while their request to add someone is in flight | Refused: the role is read in the same transaction |
| B11 | v1 and MCP, every case above | The same answer |
| B12 | Add the address of an account that has not verified it | Invited, with the same answer as an address with no account; no access until the emailed link is used (ADEV-1626) |

### C. The roster (C, S, E)

| # | Case | Expected |
|---|---|---|
| R1 | `PM+LA` | Once, from the project, admin |
| R2 | `LM` reads the roster of `L1` | Project people with names and photos; no email for those with no seat of their own. `PM+LA` shows theirs, as today |
| R3 | `LM` looks for people who are only on `L2` | Never returned: not in the roster, search or pickers |
| R4 | `X` reads the roster of `L3` | Empty |
| R5 | `LA` removes `PM` from `L1` | 409 `MEMBER_VIA_PROJECT` |
| R6 | `LA` makes `PM` admin of `L1`, then a member again | Admin on `L1` only; then no seat left |
| R7 | An older app reads the roster | `members` is exactly as before |
| R8 | `LM` reads pending project invitations | ⛔ |

### D. Losing access (S, E)

| # | Case | Expected |
|---|---|---|
| L1 | Remove `PM` | Every list gone on the next request, online or not |
| L2 | Remove `PM+LA` | `L1` stays, `L2` goes; the answer names `L1` |
| L3 | The same with `alsoFromLists` | Both go. A list the remover can't manage stays, and is named |
| L4 | Remove `PM` with an open live connection | No later event from any project list reaches them |
| L5 | Remove `PM` whose own agent is in the project, or has a seat on `L1` | The agent leaves the project and `L1`, and is offered none of their tasks. Core's `projectDeparture` names the ones leaving the project, in `agents` |
| L6 | Remove `PM+LA` whose agent is in the project and has a seat on `L1` | It leaves the project and `L2`, and stays on `L1` by its seat. With no seat of its own it leaves `L1` too |
| L7 | `PM` created one task and is assigned another, then is removed | Can still open those two and nothing else (today's rule) |
| L8 | `PM` leaves; `PM` leaves `L1` alone | Same as removal; 409 `MEMBER_VIA_PROJECT` |
| L9 | A cached list, roster or permission after any of these | Never the old answer |
| L10 | Delete the project | People there only through it lose the lists; own seats stay |

### E. Moving lists (C, S, E)

| # | Case | Expected |
|---|---|---|
| M1 | `L9` moves into the project | `PM` gains it; its own people gain nothing else |
| M2 | `L1` moves out | `PM` loses it, `LM` keeps it |
| M3 | `L1` moves to another project | The first project's people lose it, the second's gain it, in one step |
| M4 | `LO`, with no project role, takes `L1` out | Allowed (new) |
| M5 | `LA`, with no project role, takes `L1` out | 403 `PROJECT_DETACH_FORBIDDEN` |
| M6 | `PA`, with no seat on `L1`, moves it out | Refused, as today |
| M7 | `PM` moves their own list in | 403 `PROJECT_ATTACH_FORBIDDEN`, as today |
| M8 | The people named before a move | Exactly those whose access changes |

### F. Invitations (S, E)

| # | Case | Expected |
|---|---|---|
| I1 | Accept with the invited address | Joins with the invited role; every list appears |
| I2 | Accept signed in as someone else | Refused, by today's rule for lists |
| I3 | Used twice, expired, or cancelled | Refused |
| I4 | The project is deleted, or the inviter loses the right to invite, first | Refused |
| I5 | The role is changed before it is accepted | The new role |
| I6 | A list invitation | Still joins only that list |

### G. Nothing leaks, nobody is left out (S)

Run for each path in *Today*, with `PM`, `LM` and `X`:

| # | Case | Expected |
|---|---|---|
| G1 | Something happens on `L1` | `PM` and `LM` hear of it; `X` does not |
| G2 | Something happens on `L2` | `PM` hears of it; `LM` does not |
| G3 | A task moves from `L1` to `L2` | `LM` is told it is gone, and nothing about `L2` |
| G4 | A task is on both `L1` and `L2` | `LM` can open it, and `L2`'s name is not in the response |
| G5 | `LM` reads a task, comment, message or `L1` itself, or hears an event about one | No address of anybody without a seat on `L1`; `LO`'s is there |
| G6 | `PM` reads the same | Every address, as before |
| G7 | Somebody joins, leaves or changes role in the project | `LO`, `LA`, `LM` and `LV` are told to read `L1`'s people again, and their caches are cleared; `L2` and email addresses are not in the event |

### H. Agents in the project (C, S, E)

For a shared agent and for `PM`'s own. H3 is in core's `personal-agents.json`.

| # | Case | Expected |
|---|---|---|
| H1 | The agent opens and works on `L1`, `L2` and a list added later; `L9` | As a member; never `L9` |
| H2 | Anyone reads the project's people or `L1`'s roster | The agent is marked as one, with whose it is. No role to give in the project, no removal from `L1` alone, and for a personal one, admin of `L1` only where its owner owns `L1` or is an admin by a seat |
| H3 | Each person gives `PM`'s agent work on `L1`, under *Only me*, *Everyone*, and with a seat of its own that says otherwise | *Only me*: `PM` alone. *Everyone*: whoever can change tasks there. The seat's own choice wins on `L1` |
| H4 | The agent asks for its queue, claims, comments and listens live on a list it has no seat on (S) | As an agent with a seat does |
| H5 | The agent is removed, or a list moves out, while it holds a task there (S) | The task goes back to Ready with a comment |

A row that fails before this work starts is its own bug: file it separately.

**Audit, 2026-12-31 (ADEV-1584).** Every row has a test. The server's are in
`tests/integration/postgres/access-matrix-adev-1584.test.ts` (A, L4, L6, L7, M1, G4),
`project-members-adev-1581` (B to F, G7), `project-members-everywhere-adev-1580` (G1, G2),
`moved-task-leaves-old-list-adev-1589` (G3) and `project-addresses-adev-1598` (G5, G6); M8 is core's
fixture and `tests/components/project-people-adev-1582.test.tsx`. **Every row passes.**
A11 failed for people on one private list until ADEV-1624, and G4 until ADEV-1623. "As today" for
`LV` in A3 to A5: they can be assigned a task, and cannot read or write Messages or comments, nor
open attachments.

The rows about agents came with ADEV-1683: B6 and B7 in `project-members-adev-1581`, and L5, L6 and H1 to
H5 in `access-matrix-adev-1584`, for a shared agent and a personal one.

The security review added two rules, tested in the same file. An invitation to a list or a task lasts
only as long as its sender's right to give it, as one to a project does. Somebody who has left a list
gets none of its new tasks as its default assignee.

### Rules that hold for any input (property tests in core)

1. A project role never lowers anyone's access.
2. Adding someone to one list changes nothing on any other list.
3. Adding someone and then removing them leaves access exactly as it was, if they were not in the project
   before, nothing else changed in between, and `alsoFromLists` was not used. With `alsoFromLists`, the
   only other seats that go are ones the remover may manage.
4. `access_change` equals the difference between access before and after.
5. For an ordinary list, everyone in the roster can open it, and everyone who can open it other than by
   it being public is in the roster.
6. Only the list's owner can ever delete it.
7. *Only me* means nobody but the agent's owner gives it work, whatever anybody's role (R8).
8. No personal agent reaches a list its owner can't, before or after anybody leaves, seats of its own
   aside.
9. Only its owner adds a personal agent, and no agent is ever a project admin.

## Order of work

The flag stays off until step 6 is green, so each step can ship alone.

| Step | Task | Waits on |
|---|---|---|
| 1 | Core rules, fixtures and strings (ADEV-1579) | this spec |
| 2 | Server: project people count as on the list everywhere (ADEV-1580) | this spec |
| 3 | API and MCP: add, invite, change, remove, leave (ADEV-1581) | 1, 2 |
| 4 | Web: Membership tab, adding, moving, leaving (ADEV-1582) | 3 |
| 5 | iPhone, iPad and Mac: the same (ADEV-1583) | 3 |
| 6 | Access audit: the whole matrix end to end, a security review, then turn it on (ADEV-1584) | 4, 5 |
| 7 | Windows and Android, from the same core rules (ADEV-1585, ADEV-1586) | 6 |

## Choices made here

| Choice | Why |
|---|---|
| Emails hidden from one-list guests | A contractor should not get a company's address list. Easy to loosen, hard to take back |
| *Only this list* selected first | Oversharing is the main risk |
| `projectMembers` is a separate field | Older apps keep working |
| No read-only project role | Nobody has asked, and every rule above would double |
| An agent is never a project admin | Its key would make its holder one. Easy to loosen, hard to take back |
| *Everyone* includes a list's guests | It is the list rule applied to each list, so the two settings mean the same |
| No transfer of project ownership | A separate feature, not needed for this |
| Not "also add to the other lists" | It would leave many separate seats to clean up |
