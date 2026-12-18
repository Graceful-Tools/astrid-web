/**
 * Get initials from a name or email.
 *
 * Lives outside `components/ui/profile-image.tsx` so quick add can use it
 * without pulling the image component and its cache into the first load
 * (ADEV-947).
 */
export function getInitials(nameOrEmail: string | null | undefined): string {
  if (!nameOrEmail) return "?"

  // If it's an email, use first character
  if (nameOrEmail.includes("@")) {
    return nameOrEmail.charAt(0).toUpperCase()
  }

  // For names, use first letter of first and last words
  const parts = nameOrEmail.trim().split(/\s+/)
  if (parts.length >= 2) {
    return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase()
  }

  return nameOrEmail.substring(0, 2).toUpperCase()
}
