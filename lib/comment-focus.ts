/**
 * The comment a tap asked the task details to land on (ADEV-722): a Doing card's "In progress"
 * line opens its task at the pickup comment. The card and the details are different trees, so
 * the card leaves the id here and `CommentSection` takes it once that comment is on screen.
 */
let pending: { taskId: string; commentId: string } | null = null

export function requestCommentFocus(taskId: string, commentId: string): void {
  pending = { taskId, commentId }
}

/** The comment to scroll to for this task, once; null when none was asked for. */
export function takeCommentFocus(taskId: string): string | null {
  if (!pending || pending.taskId !== taskId) return null
  const { commentId } = pending
  pending = null
  return commentId
}
