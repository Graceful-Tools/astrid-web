/**
 * Quoting text an agent will later read as DATA (AWTD-1656, ADEV-558).
 *
 * The syntax the apps and the loop act on is defused and invisible characters are removed.
 * Shared by the public-intake copy (scripts/lib/public-intake.ts) and by the comment a woken
 * handoff source gets from its other half (services/handoff-result-comment.ts).
 *
 * Pure: no network, no env.
 */

const INVISIBLE = /[​-‏‪-‮⁠-⁤﻿]/g
const MARKER = /\b(AGENT-HANDBACK|AWAITING-DEPLOY|AWAITING-MERGE|LONG-RUN|BLOCKED-BY|BLOCKED-ON)\s*:/gi

export function defuse(text: string): string {
  return text
    .replace(INVISIBLE, '')
    .replace(/!\[/g, '[') // ![Title](taskId) draws a tappable task link
    .replace(/@\[/g, '[') // @[Name](userId) fires a push notification
    .replace(/\*\*Decision:\*\*/gi, 'Decision:') // draws tappable choice cards
    .replace(MARKER, (_m, name: string) => `${name.toLowerCase()} (marker removed)`)
}

/** The text as a quote block, with everything the apps or the loop act on defused. */
export function quoteUntrusted(text: string, maxChars = 2000): string {
  const clipped = text.length > maxChars ? `${text.slice(0, maxChars)}…` : text
  return defuse(clipped)
    .split(/\r?\n/)
    .map((line) => `> ${line}`.trimEnd())
    .join('\n')
}
