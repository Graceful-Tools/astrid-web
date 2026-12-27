/**
 * What one Astrid reply actually did (ADEV-1283).
 *
 * The model's own account of its work is not evidence. When it runs out of
 * steps, fails halfway or answers with nothing, the reply is written from this
 * record instead: what was changed, what did not work, what waits for a yes.
 */

import type { AgentMessages } from '@/lib/astrid-agent/agent-copy'

export interface RunItem {
  type: 'task' | 'list' | 'other'
  id?: string
  title?: string
}

export interface RunAction {
  kind: 'created' | 'updated' | 'commented' | 'deleted' | 'failed'
  item: RunItem
  /** The request, so a retry that worked replaces the failure before it. */
  request: string
}

/** A delete the model asked for. Never sent until the person says yes. */
export interface HeldDelete extends RunItem {
  type: 'task' | 'list'
  id: string
  path: string
}

export interface ToolRun {
  actions: RunAction[]
  heldDeletes: HeldDelete[]
  /** The model still wanted to act when its steps ran out. */
  outOfSteps: boolean
  /** Titles seen in responses, by id, so a report can name what it changed. */
  titles: Map<string, string>
}

export interface ToolContext {
  userId: string
  run: ToolRun
}

export function newToolRun(): ToolRun {
  return { actions: [], heldDeletes: [], outOfSteps: false, titles: new Map() }
}

export function recordAction(run: ToolRun, action: RunAction): void {
  if (action.kind !== 'failed') {
    run.actions = run.actions.filter(a => !(a.kind === 'failed' && a.request === action.request))
  }
  run.actions.push(action)
}

/** An item as the chat renders it: a tappable reference when there is something to open. */
export function describeItem(item: RunItem, messages: AgentMessages, linked = true): string {
  const copy = messages.astridAgent.reply
  const fallback = item.type === 'task' ? copy.unnamedTask : item.type === 'list' ? copy.unnamedList : copy.unnamedItem
  const title = (item.title || fallback).replace(/[[\]\n]/g, ' ').trim()
  if (!linked || !item.id || item.type === 'other') return title
  return `${item.type === 'task' ? '!' : '#'}[${title}](${item.id})`
}

/** One bullet per thing that happened, or '' when nothing did. */
export function describeActions(actions: RunAction[], messages: AgentMessages): string {
  const lines = actions.map(({ kind, item }) =>
    // A deleted item has nothing left to open.
    `- ${messages.astridAgent.reply[kind].replace('{item}', () => describeItem(item, messages, kind !== 'deleted'))}`)
  return [...new Set(lines)].join('\n')
}
