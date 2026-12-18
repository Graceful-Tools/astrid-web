/**
 * What the board's add-task form should SEND for a new task in this column
 * (task eb7fce2f).
 *
 * The status column travels as a ROLE, never as a list id — same rule
 * resolveProjectColumnMove states in lib/project-status.ts, learned the hard way twice now: the
 * rows behind columns are gone since Stage D, and a role inside `listIds` makes POST reject the
 * whole create ("Invalid list IDs: ready"), which is how adding a task to a board column
 * silently broke across that deploy.
 *
 * `listIds` is undefined (not []) when there is no domain list: an empty array means "in no
 * list", undefined lets the creator fall back to its default — different writes.
 *
 * Its own module (ADEV-946) so the task composer, which every list view loads, does not pull in
 * the whole board model for these four lines. lib/project-status.ts re-exports it.
 */
export function resolveProjectColumnCreate(
  column: { kind: string; id: string },
  domainListId: string | undefined,
): { listIds: string[] | undefined; statusRole: string | undefined } {
  return {
    listIds: domainListId ? [domainListId] : undefined,
    statusRole: column.kind === 'status' ? column.id : undefined,
  }
}
