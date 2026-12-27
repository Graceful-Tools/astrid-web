"use client"

import { AstridEmptyState } from "@/components/ui/astrid-empty-state"
import { FirstLoadGate } from "../FirstLoadGate"
import { emptyStateAnswer, emptySystemListFor, webKeyForEmptyMessage } from "@/lib/empty-state-rule"
import { foreignListIdFor } from "@/lib/task-list-scope"

interface ListEmptyStateProps {
  selectedListId: string | null | undefined
  /** The list's name, if it is a list the viewer can name. */
  listName?: string
  isPublic: boolean
  /** People on the list; at least 1 for one of the viewer's own lists, 0 for one they do not belong to. */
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
  // A public list the viewer does not belong to is read on its own, so its own read says if it is empty (ADEV-1330).
  const ownReadId = memberCount === 0 && selectedListId ? foreignListIdFor(selectedListId, []) : null
  return (
    <FirstLoadGate listId={ownReadId}>
      <AstridEmptyState
        messageKey={webKeyForEmptyMessage(answer.messageKey)}
        listName={answer.listName}
        isViewingFromFeatured={isViewingFromFeatured}
      />
    </FirstLoadGate>
  )
}
