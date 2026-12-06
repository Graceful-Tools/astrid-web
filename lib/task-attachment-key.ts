/**
 * The comment/file idempotency key a task attachment upload is stored under
 * (AWTD-1342), and how long the caller's part of it may be (ADEV-613).
 *
 * Comment keys are globally unique, so the server namespaces the caller's
 * `clientRequestId` by task. The whole key must still pass
 * `parseClientRequestId` (lib/comment-idempotency.ts, at most 128 characters),
 * so the mint checks the caller's id against what is left after the prefix.
 */

export const COMMENT_CLIENT_REQUEST_ID_MAX = 128
const PREFIX = 'task-attachment:'

export function taskAttachmentCommentKey(taskId: string, clientRequestId: string): string {
  return `${PREFIX}${taskId}:${clientRequestId}`
}

/** The longest caller `clientRequestId` whose derived key still fits. */
export function maxAttachmentClientRequestIdLength(taskId: string): number {
  return COMMENT_CLIENT_REQUEST_ID_MAX - PREFIX.length - taskId.length - 1
}
