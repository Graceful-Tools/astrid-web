import { useEffect } from "react"
import { requestCommentFocus, takeCommentFocus } from "@/lib/comment-focus"

/**
 * A Doing card's "In progress" line asked to land on its pickup comment (ADEV-722). The request
 * waits until that comment is on screen, since comments may load after the details open.
 */
export function useCommentFocus(taskId: string, comments: unknown) {
  useEffect(() => {
    const commentId = takeCommentFocus(taskId)
    if (!commentId) return
    const el = document.querySelector(`[data-comment-id="${CSS.escape(commentId)}"]`)
    if (el) el.scrollIntoView({ block: "center" })
    else requestCommentFocus(taskId, commentId)
  }, [taskId, comments])
}
