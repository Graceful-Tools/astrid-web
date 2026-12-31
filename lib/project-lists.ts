/**
 * A project's lists and people as a change to who is in it reads them (ADEV-1581). Only the shape:
 * lib/projects-service.ts loads it, and must not load what services/project-member-announce.ts needs
 * to announce with it.
 */
export const PROJECT_LIST_SELECT = {
  id: true, name: true, color: true, ownerId: true, isVirtual: true, listType: true,
  privacy: true, publicListType: true,
  listMembers: { select: { userId: true, role: true } },
} as const

export interface ProjectList {
  id: string
  name: string
  color?: string | null
  ownerId: string
  listType?: string | null
  privacy?: string | null
  publicListType?: string | null
  listMembers: ReadonlyArray<{ userId: string; role: string }>
}

export const PROJECT_PEOPLE_SELECT = {
  id: true, ownerId: true, members: { select: { userId: true, role: true } },
} as const

export interface ProjectPeopleRows {
  ownerId: string
  members: Array<{ userId: string; role: string }>
}
