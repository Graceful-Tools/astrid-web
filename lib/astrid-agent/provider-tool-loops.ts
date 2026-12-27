/**
 * One tool-calling loop per provider request shape.
 *
 * Moved out of lib/astrid-agent-runtime.ts with ADEV-1283. A loop returns the
 * model's words, or '' when it had none; it never makes up a success. What
 * happened along the way is on `context.run`, and lib/astrid-agent/compose-reply.ts
 * turns the two into the reply.
 */

import { BRAND } from '@/lib/brand/config'
import { COPILOT_BASE_URL, COPILOT_HEADERS } from '@/lib/ai/providers/copilot-provider'
import { MUSE_BASE_URL, MUSE_DEFAULT_MODEL } from '@/lib/ai/providers/muse-provider'
import { executeTool, TOOLS_CLAUDE, TOOLS_OPENAI } from '@/lib/astrid-agent/api-request-tool'
import { ProviderError } from '@/lib/astrid-agent/compose-reply'
import type { ProviderCallers } from '@/lib/astrid-agent/dispatch-ai-service'
import type { ToolContext } from '@/lib/astrid-agent/tool-run'

/** Model turns per reply. Past this the reply says it stopped early. */
const MAX_STEPS = 5

/** A provider that hangs is a failure to report, not a reply to wait for. */
const PROVIDER_TIMEOUT_MS = 60_000

async function providerError(provider: string, res: Response): Promise<ProviderError> {
  return new ProviderError(provider, res.status, await res.text().catch(() => ''))
}

async function callClaudeWithTools(
  apiKey: string, systemPrompt: string, userMessage: string,
  context: ToolContext, model?: string
): Promise<string> {
  let messages: Array<{ role: string; content: unknown }> = [
    { role: 'user', content: userMessage },
  ]

  for (let i = 0; i < MAX_STEPS; i++) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: model || 'claude-sonnet-4-6',
        max_tokens: 1024,
        system: systemPrompt,
        tools: TOOLS_CLAUDE,
        messages,
      }),
    })
    if (!res.ok) throw await providerError('Claude', res)
    const data = await res.json()

    const toolUseBlocks = (data.content || []).filter((b: { type: string }) => b.type === 'tool_use')
    const textBlocks = (data.content || []).filter((b: { type: string }) => b.type === 'text')

    if (toolUseBlocks.length === 0) {
      return textBlocks.map((b: { text: string }) => b.text).join('\n')
    }

    messages.push({ role: 'assistant', content: data.content })

    const toolResults = []
    for (const toolBlock of toolUseBlocks) {
      const result = await executeTool(toolBlock.name, toolBlock.input, context)
      toolResults.push({ type: 'tool_result', tool_use_id: toolBlock.id, content: result })
    }
    messages.push({ role: 'user', content: toolResults })

    if (data.stop_reason === 'end_turn') {
      return textBlocks.map((b: { text: string }) => b.text).join('\n')
    }
  }

  context.run.outOfSteps = true
  return ''
}

async function callOpenAIWithTools(
  apiKey: string, systemPrompt: string, userMessage: string,
  context: ToolContext, model?: string,
  // OpenAI-compatible providers (e.g. GitHub Copilot) override the endpoint base
  // and add provider-specific headers; the request/response shape is identical.
  baseUrl: string = 'https://api.openai.com/v1',
  extraHeaders: Record<string, string> = {},
): Promise<string> {
  let messages: Array<{ role: string; content: string | null; tool_calls?: unknown[]; tool_call_id?: string }> = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userMessage },
  ]

  for (let i = 0; i < MAX_STEPS; i++) {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json', ...extraHeaders },
      body: JSON.stringify({ model: model || 'gpt-4o', max_tokens: 1024, tools: TOOLS_OPENAI, messages }),
    })
    if (!res.ok) throw await providerError('OpenAI-compatible', res)
    const data = await res.json()

    const msg = data.choices?.[0]?.message
    if (!msg?.tool_calls?.length) {
      return msg?.content || ''
    }

    messages.push({ role: 'assistant', content: msg.content, tool_calls: msg.tool_calls })
    for (const tc of msg.tool_calls) {
      const args = JSON.parse(tc.function.arguments)
      const result = await executeTool(tc.function.name, args, context)
      messages.push({ role: 'tool', content: result, tool_call_id: tc.id })
    }
  }

  context.run.outOfSteps = true
  return ''
}

/**
 * GitHub Copilot and Meta's Muse (AWTD-1053) serve OpenAI-compatible chat APIs,
 * so they reuse callOpenAIWithTools with their own base URL, headers and default
 * model rather than maintaining another tool-calling loop each.
 */
function openAICompatibleWithTools(baseUrl: string, defaultModel: string, headers: Record<string, string> = {}) {
  return (apiKey: string, systemPrompt: string, userMessage: string, context: ToolContext, model?: string) =>
    callOpenAIWithTools(apiKey, systemPrompt, userMessage, context, model || defaultModel, baseUrl, headers)
}
const callCopilotWithTools = openAICompatibleWithTools(COPILOT_BASE_URL, 'gpt-4.1', COPILOT_HEADERS)
const callMuseWithTools = openAICompatibleWithTools(MUSE_BASE_URL, MUSE_DEFAULT_MODEL)

async function callGeminiWithTools(
  apiKey: string, systemPrompt: string, userMessage: string,
  context: ToolContext, model?: string
): Promise<string> {
  const modelId = model || 'gemini-2.5-flash'

  // Gemini function declaration format
  const tools = [{
    functionDeclarations: [{
      name: 'api_request',
      description: `Make an authenticated HTTP request to the ${BRAND.appName} API. Use this for ALL actions.`,
      parameters: {
        type: 'OBJECT',
        properties: {
          method: { type: 'STRING', enum: ['GET', 'POST', 'PUT', 'DELETE'], description: 'HTTP method' },
          path: { type: 'STRING', description: 'API path starting with /api/v1/' },
          body: { type: 'OBJECT', description: 'Request body for POST/PUT', properties: {} },
          query: { type: 'OBJECT', description: 'Query parameters for GET', properties: {} },
        },
        required: ['method', 'path'],
      },
    }],
  }]

  let contents: Array<{ role: string; parts: unknown[] }> = [
    { role: 'user', parts: [{ text: userMessage }] },
  ]

  for (let i = 0; i < MAX_STEPS; i++) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent?key=${apiKey}`, {
      method: 'POST',
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        tools,
        generationConfig: { maxOutputTokens: 1024 },
      }),
    })
    if (!res.ok) throw await providerError('Gemini', res)
    const data = await res.json()

    const candidate = data.candidates?.[0]
    const parts = candidate?.content?.parts || []

    // Check for function calls
    const functionCalls = parts.filter((p: { functionCall?: unknown }) => p.functionCall)
    const textParts = parts.filter((p: { text?: string }) => p.text)

    if (functionCalls.length === 0) {
      return textParts.map((p: { text: string }) => p.text).join('\n')
    }

    // Add assistant response to conversation
    contents.push({ role: 'model', parts })

    // Execute function calls and add results
    const functionResponses = []
    for (const part of functionCalls) {
      const fc = part.functionCall
      const result = await executeTool(fc.name, fc.args || {}, context)
      functionResponses.push({
        functionResponse: {
          name: fc.name,
          response: JSON.parse(result),
        },
      })
    }
    contents.push({ role: 'user', parts: functionResponses })
  }

  context.run.outOfSteps = true
  return ''
}

export const PROVIDER_CALLERS: ProviderCallers = {
  claude: callClaudeWithTools,
  openai: callOpenAIWithTools,
  gemini: callGeminiWithTools,
  copilot: callCopilotWithTools,
  muse: callMuseWithTools,
}
