/**
 * Who `@` offers, in order (ADEV-1691). astrid-core's `mentionCandidates` decides it; that rule is not
 * in the browser build, so this is its one TypeScript form, held to core's `mention-candidates.json`
 * by tests/lib/mention-people-contract-adev-1691.test.ts.
 */
import type { User } from "@/types/task"

interface PeopleOfList {
  id: string
  owner?: User | null
  members?: User[] | null
  listMembers?: Array<{ user?: User | null }> | null
  admins?: User[] | null
}

export interface MentionSources {
  /** Offered first: the account's agents. */
  agents?: User[]
  task?: { creator?: User | null; assignee?: User | null }
  lists?: PeopleOfList[]
  /** By list id: the owner and members of the project that list is in, never those of its other lists. */
  projectPeople?: ReadonlyMap<string, User[]>
  /** The reader, who is never offered to themselves. */
  me?: string
}

/** What was typed after `@` is found in a name or an address, in any case. */
export function matchesMention(user: User, typed: string): boolean {
  const search = typed.toLowerCase()
  return [user.name, user.email].some(text => text?.toLowerCase().includes(search))
}

/** The first mention of a person wins, so an address already shown is not lost to a row without one. */
export function mentionPeople({ agents = [], task, lists = [], projectPeople, me }: MentionSources): User[] {
  const people = new Map<string, User>()
  const note = (user: User | null | undefined) => {
    if (user && user.id !== me && !people.has(user.id)) people.set(user.id, user)
  }
  agents.forEach(note)
  note(task?.creator)
  note(task?.assignee)
  for (const list of lists) {
    note(list.owner)
    list.members?.forEach(note)
    list.listMembers?.forEach(member => note(member.user))
    list.admins?.forEach(note)
    projectPeople?.get(list.id)?.forEach(note)
  }
  return [...people.values()]
}
