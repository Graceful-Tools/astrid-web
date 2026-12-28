import type { PrismaClient } from '@prisma/client'

/**
 * Wrong on purpose, and accepted by `tsc`: `enablePushReminders` is on ReminderSettings, not User.
 * tests/rules/prisma-args-name-real-fields.test.ts must report it (ADEV-1406). Never imported.
 */
export const selectsAFieldUserDoesNotHave = (prisma: PrismaClient) =>
  prisma.user.findUnique({ where: { id: 'x' }, select: { isAIAgent: true, enablePushReminders: true } })
