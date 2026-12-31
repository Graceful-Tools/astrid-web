/**
 * Live events that arrive while a read from the server is on its way (ADEV-1607).
 *
 * The server read its rows before those changes, so merging the answer undid them: a list whose task
 * had just arrived went back to 0, and stayed there until the next refresh. A read notes the changes
 * made while it was out and makes them again on top of its answer. Every change must therefore be
 * safe to make twice.
 */

type Change<T> = (rows: T[]) => T[]

export function createLiveChanges<T>(setRows: (change: Change<T>) => void) {
  const reads = new Set<Change<T>[]>()
  return {
    /** Put a live event's change on screen, and note it for every read under way. */
    apply(change: Change<T>) {
      reads.forEach(missed => missed.push(change))
      setRows(change)
    },
    /** Call just before asking the server; `replay` on the merged answer, `done` however it ends. */
    startRead() {
      const missed: Change<T>[] = []
      reads.add(missed)
      return {
        replay: (rows: T[]) => missed.reduce((current, change) => change(current), rows),
        done: () => { reads.delete(missed) },
      }
    },
  }
}
