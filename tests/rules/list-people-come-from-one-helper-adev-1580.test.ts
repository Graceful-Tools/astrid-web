/**
 * RULE (ADEV-1580): who is on a list comes from lib/list-people.ts.
 *
 * Somebody in a project is on every list in it. Eight server paths did not know that, because each
 * read `listMembers` by itself: a project member could open a list and then not be assigned on it,
 * hear about it or find anyone there. This fails when server code reads the seats by hand again.
 *
 * WHEN THIS FAILS, use the helper:
 *   - "who hears about this?"         → listPeopleIds / taskPeopleIds (load LIST_PEOPLE_SELECT), or
 *                                       readPeopleOnLists when the row itself goes on the wire
 *   - "which lists is this person on?" → onList(userId), or onListWhere(userId) on Prisma 7
 *   - "what may they do?"              → lib/list-permissions.ts, with the project loaded
 * Add a file below only when it is about the SEATS themselves, and say why.
 */
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()

/** A filter on somebody's seat: Prisma 7's, then Prisma 8's. */
const SEAT_FILTER = /listMembers:\s*\{\s*(some|none)\b|listMembers\s*\.(some|none|every)\(/
/** Walking the seats of a loaded list. */
const SEAT_WALK = /listMembers\b(\s*\?\?\s*\[\]\s*\))?\??\s*\.(forEach|map|flatMap|some|find|filter)\(|of \(?[\w.]+\.listMembers\b/
/** Hiding from the compiler that a list was loaded without its project. */
const CAST_AWAY = /\b(getListMemberIds|audienceForTask|audienceForList|commentAudience|listPeopleIds|taskPeopleIds)\([^)\n]*\bas (never|any)\b/

const readsSeats = (source: string) => [SEAT_FILTER, SEAT_WALK, CAST_AWAY].some(pattern => pattern.test(source))

const ABOUT_THE_SEATS: Record<string, string> = {
  'lib/list-people.ts': 'the helper',
  'lib/prisma8-filters.ts': 'onListWhere and listVisibilityWhere for Prisma 8',
  'lib/list-permissions.ts': 'the permission rule and its queries, project included',
  'lib/core-rules/list-permissions-decider.ts': 'hands the seats and the project to astrid-core',
  'lib/list-project-moves.ts': "moving a list asks for the list's OWN admin (rule R6)",
  'lib/api-auth-middleware.ts': 'requireListAccess asks for a role; the project is beside it',
  'lib/project-list-memberships.ts': 'lists somebody has NO seat on',
  'lib/project-addresses.ts': 'whose address shows depends on seat or project (rule R9), so it keeps them apart',
  'lib/hidden-task-lists.ts': 'reads who the payload itself shows on a list; everybody else is looked up',
  'app/api/tasks/[id]/share-to-claude/route.ts': 'asks for a seat role; the project is beside it',
  'app/api/v1/public/lists/route.ts': 'leaves out public lists the caller already runs',
  'lib/custom-agents/agent-names.ts': 'names each member the payload carries; who is on the list comes from personal-agent.ts',
  'services/task-move-broadcast.ts': 'the row is TASK_FULL_INCLUDE, which loads the project',
  'services/task-import.ts': 'matches names and addresses; the project is beside it',
  'app/api/mcp/operations/handlers/list-operations.ts': 'answers with the roster',
  'app/api/mcp/operations/handlers/member-operations.ts': 'answers with the roster',
  'app/api/v1/lists/[id]/members/route.ts': 'answers with the roster, and adds a seat',
  'app/api/v1/lists/[id]/members/[userId]/route.ts': 'changes one seat',
  'app/api/v1/tasks/route.ts': 'answers with the roster',
  'app/api/v1/users/me/export/route.ts': 'exports the roster',
  'app/api/v1/users/search/route.ts': 'a local array of results, not the relation',
  'lib/database-utils.ts': 'answers with the roster',
  'lib/list-member-utils.ts': 'getAllListMembers is the roster, with addresses',
  'lib/list-invite.ts': 'whether somebody already has a seat',
  'lib/list-ownership-transfer.ts': 'a list is handed to somebody with a seat on it',
  'lib/task-detail/create-list-for-task.ts': 'browser code: whom to give a seat on a new list',
  'lib/reminder-service.ts': "names for the email; the project's people are read beside it",
  'lib/project-access-note.ts': 'browser code: hands the seats and the project to astrid-core',
  'lib/mention-people.ts': "browser code: core's order for `@`, and the project's people are beside the seats (ADEV-1691)",
  'lib/astrid-reply.ts':'copies what the caller loaded to astrid-core',
  'services/github-projects-lifecycle.service.ts': 'matches the seats to a GitHub board',
  'services/list-member.service.ts': 'the seats that were added and removed',
  'services/list-update.service.ts': 'whether a new list was made with an agent in a seat; one from its project was turned on before (ADEV-1743)',
  'services/assigned-to-me-filter.service.ts': "whether an owner seated an agent; their projects' agents are asked for beside it",
}

const files = globSync('{app/api,lib,services,mcp}/**/*.ts', { cwd: ROOT }).map(file => file.replaceAll('\\', '/'))
const readers = files.filter(file => readsSeats(readFileSync(join(ROOT, file), 'utf8')))

describe('who is on a list comes from lib/list-people.ts (ADEV-1580)', () => {
  it('finds server code to check', () => {
    expect(files.length).toBeGreaterThan(500)
  })

  it.each([
    ['a filter', 'where: { OR: [{ ownerId: userId }, { listMembers: { some: { userId } } }] }'],
    ['a filter over lines', 'listMembers: {\n  some: { userId } }'],
    ['a Prisma 8 filter', 'where(list => list.listMembers.none({ userId }))'],
    ['a loop','list.listMembers.forEach(m => ids.add(m.userId))'],
    ['an optional loop', 'list.listMembers?.map(m => m.userId)'],
    ['a defaulted loop', '(list.listMembers ?? []).map(m => m.userId)'],
    ['a for loop', 'for (const m of list.listMembers) ids.add(m.userId)'],
    ['a cast', 'getListMemberIds(list as never)'],
  ])('notices %s', (_name, source) => {
    expect(readsSeats(source)).toBe(true)
  })

  it('no other file reads the seats by hand', () => {
    expect(readers.filter(file => !(file in ABOUT_THE_SEATS))).toEqual([])
  })

  it('every exception still needs to be one', () => {
    expect(Object.keys(ABOUT_THE_SEATS).filter(file => !readers.includes(file))).toEqual([])
  })
})
