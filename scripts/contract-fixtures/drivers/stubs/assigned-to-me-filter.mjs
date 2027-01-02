// Giving somebody the "Assigned to Me" filter writes to the database. Only PUT does it, and the
// agent-modes driver records GET, so a call here means the fixture is no longer what it says.
export function giveAssignedToMeFilter() {
  throw new Error('agent-modes driver: giveAssignedToMeFilter is stubbed and must not be called')
}
