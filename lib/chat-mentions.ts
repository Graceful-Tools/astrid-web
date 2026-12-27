/** Reading `@[Display Name](user-id)`, the mention markup every client's composer writes. Client-safe. */

const MENTION_PATTERN = /@\[([^\]]+)\]\(([^)]+)\)/g

/** Each mentioned id once, in order. */
export function mentionedUserIds(content: string | null | undefined): string[] {
  return [...new Set([...(content ?? '').matchAll(MENTION_PATTERN)].map(match => match[2]))]
}
