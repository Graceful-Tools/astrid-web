/**
 * Astrid could not read whether this agent is connected (ADEV-1478). Not an answer: the agent may
 * well be working, so nobody is told to reconnect it. Nothing was written; trying again is right.
 */
export class AgentConnectionUnknownError extends Error {
  constructor(readonly agent: { name: string | null; email: string }) {
    super(`Could not check whether ${agent.name || agent.email} is connected. Try again in a moment.`)
    this.name = 'AgentConnectionUnknownError'
  }
}
