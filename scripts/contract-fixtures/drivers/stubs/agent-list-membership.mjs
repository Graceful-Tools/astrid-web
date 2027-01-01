// Taking an agent off lists reaches Redis and the live stream. Only PUT does it, and the
// agent-modes driver records GET, so a call here means the fixture is no longer what it says.
export function removeAgentFromOwnedLists() {
  throw new Error('agent-modes driver: removeAgentFromOwnedLists is stubbed and must not be called')
}
