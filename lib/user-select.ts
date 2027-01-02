/**
 * Prisma selects for embedding a user in a response.
 *
 * The User model carries email, pendingEmail, emailVerificationToken,
 * mcpSettings (the AI-credential blob) and webhookUrl. `include: { creator:
 * true }` returns all of them, and the public task feeds did exactly that on an
 * endpoint that needs no authentication at all — leaking a token that can
 * hijack a pending email change (task 49dcf609).
 *
 * So: never `true` for a user relation. Pick one of these. Held by
 * tests/rules/no-whole-user-rows-adev-1597.test.ts.
 */

/** For feeds and lists visible to people outside the account. No email. */
export const publicUserSelect = {
  id: true,
  name: true,
  image: true,
  isAIAgent: true,
} as const

/** For responses to someone already inside the account, where email is shown. */
export const safeUserSelect = {
  id: true,
  name: true,
  email: true,
  image: true,
  isAIAgent: true,
} as const

/**
 * For the task shapes the services read and return: `aiAgentType` too, which the agent
 * dispatch after a write reads off the assignee. Public already: v1 tasks carry it.
 */
export const taskUserSelect = {
  ...safeUserSelect,
  aiAgentType: true,
} as const

/** `safeUserSelect` for a Prisma 8 query. */
export const SAFE_USER_NAMES = ['id', 'name', 'email', 'image', 'isAIAgent'] as const

/** `taskUserSelect` for a Prisma 8 query, which takes names: `user.select(...TASK_USER_COLUMNS)`. */
export const TASK_USER_COLUMNS = ['id', 'name', 'email', 'image', 'isAIAgent', 'aiAgentType'] as const
