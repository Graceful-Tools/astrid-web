/**
 * Who is looking at a list's header (ADEV-1196): the access half of core's `surfaceHeader` question.
 *
 * The phone header and the desktop header both ask with this, so they cannot answer differently
 * about who gets the gear. It is about the person and the list only: filters are never an input
 * (ADEV-1185).
 */
import { canEditListSettings, hasExplicitListRole } from "@/lib/list-permissions"
import { surfaceHeaderShows, type SurfaceHeaderInput } from "@/lib/surface-header"

type List = NonNullable<Parameters<typeof canEditListSettings>[0]>

export type ListHeaderAccess = Pick<SurfaceHeaderInput, "canManage" | "member" | "public" | "featured">

export function listHeaderAccess(list: List, userId?: string | null, featured = false): ListHeaderAccess {
  const member = Boolean(userId) && hasExplicitListRole({ id: userId! }, list)
  return {
    canManage: canEditListSettings(list, userId),
    member,
    // Core's word for a passer-by is "public list, no role". A private list can also be open without
    // one (a GitHub label's list, a read-only seat), and that person is a passer-by too: only an
    // owner, admin or member sees list settings, as on iPhone (`ListPermissions.canOpenSettings`).
    public: list.privacy === "PUBLIC" || !member,
    featured,
  }
}

/** Does this person get the list's gear? Core's answer, for a header that draws the gear itself. */
export function listHeaderShowsGear(list: List, userId?: string | null, featured = false): boolean {
  return surfaceHeaderShows({ surface: "list", ...listHeaderAccess(list, userId, featured) }, "gear")
}
