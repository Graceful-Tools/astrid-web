/**
 * GitHub Copilot AI Provider
 *
 * Copilot's chat API is OpenAI-compatible, so this is a thin wrapper over
 * callOpenAI pointed at the Copilot endpoint with the integration headers
 * Copilot requires. `apiKey` is the user's own GitHub token (resolved upstream
 * by copilotTokenFor), so entitlement follows that user's Copilot subscription.
 * The token is never logged.
 *
 * There is no hosted Copilot gateway (ADEV-246, ADEV-566): developers run
 * Copilot on their own machine with `astrid-agent run --harness copilot`.
 */

import { BRAND } from '@/lib/brand/config'
import { callOpenAI, OPENAI_REPOSITORY_TOOLS, type OpenAIProviderOptions } from './openai-provider'
import type { AIProviderResponse } from './types'

export const COPILOT_REPOSITORY_TOOLS = OPENAI_REPOSITORY_TOOLS

export type CopilotProviderOptions = OpenAIProviderOptions

export const COPILOT_DEFAULT_MODEL = 'gpt-4.1'
export const COPILOT_BASE_URL = 'https://api.githubcopilot.com'
export const COPILOT_HEADERS: Record<string, string> = {
  'Copilot-Integration-Id': 'vscode-chat',
  'Editor-Version': `${BRAND.appName}/1.0`,
}

export async function callCopilot(options: CopilotProviderOptions): Promise<AIProviderResponse> {
  return callOpenAI({
    ...options,
    model: options.model ?? COPILOT_DEFAULT_MODEL,
    baseUrl: COPILOT_BASE_URL,
    extraHeaders: { ...COPILOT_HEADERS, ...(options.extraHeaders ?? {}) },
  })
}
