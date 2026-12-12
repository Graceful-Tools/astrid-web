/**
 * ADEV-866: what counts as an owner answering option 1 ("Land it") on a merge approval card. The
 * tap posts "1 — Land it"; a typed reply that is only the option's label counts too, so "Land it"
 * is not ignored while the PR sits green. Anything else ("Not yet", "land it later") does not.
 */
export const MERGE_CARD_OPTION_ONE_LABEL = 'land it'

const TAP = /^\s*1\s*[—–-]/
const TYPED = new RegExp(`^(?:1\\s*[.):\\u2014\\u2013-]?\\s*)?(?:${MERGE_CARD_OPTION_ONE_LABEL})?[\\s.!?\\u2026]*$`, 'i')

export function isMergeCardOptionOneReply(content: string | null | undefined): boolean {
  const text = (content ?? '').trim()
  return TAP.test(text) || (text !== '' && TYPED.test(text) && /^(?:1|land it)/i.test(text))
}
