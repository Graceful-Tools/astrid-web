/**
 * The kinds of personal agent and who may give one work, as plain values a browser can import
 * (ADEV-1381). `personal-agent.ts` holds the rules and reads the database, so it stays on the server.
 */
export const AGENT_KINDS = ['claude', 'copilot', 'codex', 'gemini', 'muse', 'custom'] as const
export type AgentKind = (typeof AGENT_KINDS)[number]
export const isAgentKind = (value: unknown): value is AgentKind => AGENT_KINDS.includes(value as AgentKind)

export const WORK_FROM = ['onlyMe', 'everyoneOnList'] as const
export type WorkFrom = (typeof WORK_FROM)[number]
export const isWorkFrom = (value: unknown): value is WorkFrom => WORK_FROM.includes(value as WorkFrom)
