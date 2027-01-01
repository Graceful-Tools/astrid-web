/**
 * The line that marks a task as an action only a person can do (ADEV-1454, ADEV-1668;
 * docs/FIXALL_WORKFLOW.md → *A person must act*).
 *
 * `inbox.ideas` leaves a task with this line out, so no agent run wakes to clarify it. Anything
 * that files such a task builds the line with `whyYouLine`. Pure, so scripts can use it too.
 */
const WHY_YOU = '**Why you:**'

/** The reason a person is needed, as the marker line. It must be a line of its own. */
export function whyYouLine(reason: string): string {
  return `${WHY_YOU} ${reason}`
}

/** True when a description carries the marker at a line's start: a mention is not a marker. */
export function isPersonAction(description: string | null): boolean {
  return description?.split('\n').some(line => line.startsWith(WHY_YOU)) ?? false
}
