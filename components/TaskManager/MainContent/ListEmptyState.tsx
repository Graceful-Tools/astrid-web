"use client"

import { AstridEmptyState } from "@/components/ui/astrid-empty-state"
import { FirstLoadGate } from "../FirstLoadGate"
import { emptyStateAnswer, emptySystemListFor, webKeyForEmptyMessage } from "@/lib/empty-state-rule"

interface ListEmptyStateProps {
  selectedListId: string | null | undefined
  /** The list's name, if it is a list the viewer can name. */
  listName?: string
  isPublic: boolean
  /** People on the list; a list found with none still reads as personal. */
  memberCount: number
  isViewingFromFeatured?: boolean
}

/**
 * What an empty list says (ADEV-952): astrid-core's `emptyState` rule answers, the words are the
 * locale's. Loaded lazily (MainContent): it draws only when a list has no tasks, and the first
 * load is at its ceiling. Until the tasks have loaded once, FirstLoadGate answers instead (ADEV-1328).
 */
export function ListEmptyState({ selectedListId, listName, isPublic, memberCount, isViewingFromFeatured }: ListEmptyStateProps) {
  const answer = emptyStateAnswer({
    surface: "list",
    system: emptySystemListFor(selectedListId),
    public: isPublic,
    memberCount,
    featured: isViewingFromFeatured,
    listName,
  })
  return (
    <FirstLoadGate>
      <AstridEmptyState
        messageKey={webKeyForEmptyMessage(answer.messageKey)}
        listName={answer.listName}
        isViewingFromFeatured={isViewingFromFeatured}
      />
    </FirstLoadGate>
  )
}
