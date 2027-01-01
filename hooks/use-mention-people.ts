"use client"

/** Who `@` offers in a task's comments and in a list's chat (ADEV-1691). The order is lib/mention-people.ts. */
import { useEffect, useMemo, useState } from "react"
import { useFeatureFlags } from "@/contexts/feature-flag-context"
import { useAsyncData } from "@/hooks/useAsyncData"
import { apiGet } from "@/lib/api"
import { BRAND } from "@/lib/brand/config"
import { useTranslations } from "@/lib/i18n/client"
import { fetchListMembers, type ListMembersAnswer } from "@/lib/list-roster"
import { mentionPeople } from "@/lib/mention-people"
import { PROJECT_MEMBERS_FEATURE_KEY } from "@/lib/project-members-shared"
import type { Task, TaskList, User } from "@/types/task"

type ListRef = Pick<TaskList, "id" | "projectId">

const NOBODY: ReadonlyMap<string, User[]> = new Map()

/** The comment bar and the comments above it ask at the same moment: one request answers both. */
const inFlight = new Map<string, Promise<ListMembersAnswer>>()
function readMembers(listId: string): Promise<ListMembersAnswer> {
  const asked = inFlight.get(listId)
  if (asked) return asked
  const read = fetchListMembers(listId).finally(() => inFlight.delete(listId))
  inFlight.set(listId, read)
  return read
}

/**
 * The people on these lists through their project, by list. Read from the list's own members, because
 * somebody on one list cannot read its project, and the server leaves out an address they may not see.
 */
function useProjectPeople(lists: ListRef[]): ReadonlyMap<string, User[]> {
  const enabled = useFeatureFlags().isEnabled(PROJECT_MEMBERS_FEATURE_KEY)
  const { t } = useTranslations()
  const unknown = t("tasks.commentsSection.unknownUser")
  const key = enabled ? lists.filter(list => list.projectId).map(list => list.id).join(",") : ""
  const { data } = useAsyncData(async () => new Map(await Promise.all(
    key.split(",").map(async (listId): Promise<[string, User[]]> => {
      // A failed read offers the list's own people, as before.
      const { projectMembers = [] } = await readMembers(listId).catch((): ListMembersAnswer => ({}))
      return [listId, projectMembers.map(({ user }) => ({
        id: user.id,
        name: user.name || (user.email ? null : unknown),
        email: user.email ?? "",
        image: user.image,
        isAIAgent: user.isAIAgent,
        createdAt: new Date(0),
      }))]
    }),
  )), { queryKey: key, skip: !key })
  return data ?? NOBODY
}

/** Astrid, who can be mentioned on any task. */
function useAstrid(): User | null {
  const [astrid, setAstrid] = useState<User | null>(null)
  useEffect(() => {
    apiGet("/api/v1/users/me/available-agents")
      .then(r => r.json())
      .then(data => {
        const found = (data.agents || []).find((a: { email: string }) => a.email === `astrid@${BRAND.agentEmailDomain}`)
        if (found) {
          const { id, name, email, image } = found
          setAstrid({ id, name, email, image, createdAt: new Date(), isAIAgent: true })
        }
      })
      .catch(() => {})
  }, [])
  return astrid
}

const NO_LISTS: TaskList[] = []

/**
 * A task's list with what its loaded copy adds: the task's own copy often holds only ids. A board
 * column is the project's own, so it is not asked for the same people a second time.
 */
function withLoadedCopy(list: TaskList, loaded: TaskList | undefined) {
  return {
    id: list.id,
    projectId: (list.listType ?? loaded?.listType) === "status" ? null : list.projectId ?? loaded?.projectId,
    owner: list.owner ?? loaded?.owner,
    members: [...(list.members ?? []), ...(loaded?.members ?? [])],
    listMembers: [...(list.listMembers ?? []), ...(loaded?.listMembers ?? [])],
    admins: [...(list.admins ?? []), ...(loaded?.admins ?? [])],
  }
}

/** For a comment or a reply on `task`. `loadedLists` are the reader's lists. */
export function useTaskMentionPeople(task: Task, me: string, loadedLists: TaskList[] = NO_LISTS): User[] {
  const astrid = useAstrid()
  const lists = useMemo(
    () => (task.lists ?? []).map(list => withLoadedCopy(list, loadedLists.find(({ id }) => id === list.id))),
    [task.lists, loadedLists],
  )
  const projectPeople = useProjectPeople(lists)
  return useMemo(
    () => mentionPeople({ agents: astrid ? [astrid] : [], task, lists, projectPeople, me }),
    [astrid, task, lists, projectPeople, me],
  )
}

/** For a list's chat: the members it was given, then the people there through the project. */
export function useListMentionPeople(members: User[], list: ListRef | undefined, me: string): User[] {
  const refs = useMemo(() => (list ? [list] : []), [list])
  const projectPeople = useProjectPeople(refs)
  return useMemo(
    () => mentionPeople({ agents: members, lists: refs, projectPeople, me }),
    [members, refs, projectPeople, me],
  )
}
