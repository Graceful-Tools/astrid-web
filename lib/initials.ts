/**
 * Get initials from a name or email, the way core does
 * (astrid-rules `User::initials`, ADEV-1102): the first two words of a name,
 * two letters of a single word or an email, "•" for nobody.
 *
 * Lives outside `components/ui/profile-image.tsx` so quick add can use it
 * without pulling the image component and its cache into the first load
 * (ADEV-947).
 */
export function getInitials(nameOrEmail: string | null | undefined): string {
  const text = nameOrEmail?.trim()
  if (!text) return "•"

  const words = text.includes("@") ? [text] : text.split(/\s+/)
  if (words.length >= 2) {
    return (Array.from(words[0])[0] + Array.from(words[1])[0]).toUpperCase()
  }
  return Array.from(text).slice(0, 2).join("").toUpperCase()
}
