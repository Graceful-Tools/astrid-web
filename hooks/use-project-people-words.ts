"use client"

/**
 * The words around a project's people (ADEV-1582): core's own strings, the ones iPhone and Mac show,
 * from the vendored catalog. `ready` is false until they are loaded, and a screen that asks somebody
 * to agree to something waits for it: a question with its key or a blank in place of the names is not
 * one to answer.
 */
import { useCoreWords } from "@/hooks/use-core-words"
import { fillMessage } from "@/components/shared/RichMessage"
import { ApiError, refusalReason } from "@/lib/api"
import type { NamedAccessChange } from "@/lib/project-access-note"

/** What the API says is wrong, in core's words for it. */
const REFUSED: Record<string, string> = {
  PROJECT_MEMBERS_FORBIDDEN: "project_people.refused.forbidden",
  PROJECT_OWNER_FIXED: "project_people.refused.owner_fixed",
  AGENTS_ARE_MEMBERS: "project_people.refused.agent_role",
  AGENT_NOT_YOURS: "agents.personal.not_your_agent",
  PROJECT_MEMBERS_ON_GITHUB: "project_people.refused.on_github",
  PROJECT_IS_GOALS_ONLY: "project_people.refused.goals_only",
  MEMBER_VIA_PROJECT: "project_people.here_through_project",
}

export function useProjectPeopleWords(needed: boolean) {
  const coreWord = useCoreWords(needed)
  const word = (key: string, values: Record<string, string> = {}) =>
    fillMessage(coreWord(`project_people.${key}`) ?? "", values)

  /** "Ann, Bob, Cy and 4 more" */
  const people = (names: string[], shown: number) => {
    const named = names.slice(0, shown).join(", ")
    return names.length > shown
      ? word("names_and_more", { names: named, count: String(names.length - shown) })
      : named
  }

  /** Who gains and who loses access, one line each; none when nobody does. */
  const accessLines = ({ gains, loses, namesShown, deletesProject }: NamedAccessChange): string[] => {
    if (deletesProject) return loses.length > 0 ? [word("delete.lose_access", { count: String(loses.length) })] : []
    return [
      ...(gains.length > 0 ? [word("move.gain_access", { people: people(gains, namesShown) })] : []),
      ...(loses.length > 0 ? [word("move.lose_access", { people: people(loses, namesShown) })] : []),
    ]
  }

  /** Why the server said no, or null when it did not say. */
  const refusal = (error: unknown): string | null => {
    const code = error instanceof ApiError ? (error.detail as { code?: unknown } | null)?.code : null
    const known = typeof code === "string" && REFUSED[code] ? coreWord(REFUSED[code]) : null
    return known || refusalReason(error)
  }

  return { ready: coreWord("project_people.group.only_on_list") !== null, word, accessLines, refusal }
}

export type ProjectPeopleWords = ReturnType<typeof useProjectPeopleWords>
