/**
 * The words Astrid says that no model wrote: setup prompts, failures, reports of
 * what was done, and the question before a delete.
 *
 * They live in the locale files under `astridAgent`, and are read here on the
 * server because the reply is a stored message, not a rendered string.
 */

import { applyBrandToMessages } from '@/lib/brand/i18n-values'
import type en from '@/lib/i18n/locales/en.json'

export type AgentMessages = Pick<typeof en, 'userMenu' | 'settingsPages' | 'astridAgent'>

export const MODEL_SETTINGS_PATH = '/settings/agents'

/** One language's messages, English when the locale has no file. */
export async function loadAgentMessages(locale: string): Promise<AgentMessages> {
  try {
    return applyBrandToMessages((await import(`@/lib/i18n/locales/${locale}.json`)).default)
  } catch {
    return applyBrandToMessages((await import('@/lib/i18n/locales/en.json')).default)
  }
}

/** Markdown link to Settings → Agents, labelled with the page's own translated names. */
export function agentSettingsLink(messages: AgentMessages): string {
  return `[${messages.userMenu.settings} > ${messages.settingsPages.aiAgents.title}](${MODEL_SETTINGS_PATH})`
}
