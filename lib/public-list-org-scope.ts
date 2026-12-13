/**
 * Who can see a PUBLIC list (ADEV-886).
 *
 * "Organization" has no model of its own in this codebase (BUSINESS_RUNTIME_BINDING_RFC.md
 * defers one; a deployment is one business by construction). The closest tenant that exists
 * is the GitHub App installation a project belongs to (`Project.githubInstallationId`,
 * AWTD-1149), and the people who can act on it (`GitHubInstallationAccess`).
 *
 * So a PUBLIC list that sits in a project of an installation is visible only to users with
 * access to that installation. A public list in no project, or in a project of no
 * installation (a personal list), stays public to everyone. Additive: no column, no data
 * change. Every public read goes through the clauses here rather than inlining the check.
 */

/**
 * Pure clauses only, no Prisma: `lib/list-permissions.ts` uses them and reaches client
 * bundles. The caller's organizations come from `getUserInstallationIds`
 * (`public-list-org-access.ts`).
 */

/**
 * The `where` fragment a PUBLIC list must satisfy to be visible to a user whose
 * organizations are `installationIds`. Combine with `privacy: 'PUBLIC'`.
 */
export function publicListOrgWhere(installationIds: number[]) {
  return {
    OR: [
      { projectId: null },
      { project: { githubInstallationId: null } },
      ...(installationIds.length > 0
        ? [{ project: { githubInstallationId: { in: installationIds } } }]
        : []),
    ],
  }
}

/** `privacy: 'PUBLIC'` narrowed to the user's organizations. */
export function visiblePublicListWhere(installationIds: number[]) {
  // AND-wrapped so it composes with a caller's own `OR` (search) without replacing it.
  return { privacy: 'PUBLIC' as const, AND: [publicListOrgWhere(installationIds)] }
}

/** The same rule for a list already in hand (it must carry `project.githubInstallationId`). */
export function canSeePublicList(
  list: { project?: { githubInstallationId?: number | null } | null },
  installationIds: number[],
): boolean {
  const tenant = list.project?.githubInstallationId
  return tenant == null || installationIds.includes(tenant)
}

/** A stable fragment for cache keys, so one organization's page is never served to another. */
export function orgScopeCacheKey(installationIds: number[]): string {
  return installationIds.length > 0 ? installationIds.join('-') : 'personal'
}
