import { getUserRoleInList } from '@/lib/list-permissions'
import { buildUser } from '../fixtures/domain'
import { describe, it, expect } from 'vitest'
import {
  getAllListMembers,
  hasListAccess,
  isListAdminOrOwner,
  isListOwner,
  getListMemberIds,
  canAccessList,
} from '@/lib/list-member-utils'
import type { TaskList, User } from '@/types/task'

describe('List Member Utils - getAllListMembers', () => {
  const mockOwner: User = buildUser({
    id: 'owner-1',
    email: 'owner@example.com',
    name: 'Owner User',
  })

  const mockAdmin: User = buildUser({
    id: 'admin-1',
    email: 'admin@example.com',
    name: 'Admin User',
  })

  const mockMember: User = buildUser({
    id: 'member-1',
    email: 'member@example.com',
    name: 'Member User',
  })

  describe('Owner field', () => {
    it('should return owner from owner field', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Test List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      const members = getAllListMembers(list)

      expect(members).toHaveLength(1)
      expect(members[0]).toMatchObject({
        id: mockOwner.id,
        role: 'owner',
        isOwner: true,
        isAdmin: false,
        isMember: false,
      })
    })
  })

  describe('ListMember table with roles', () => {
    it('should return admin from listMembers with user relation loaded', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Test List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        listMembers: [
          {
            id: 'lm-1',
            listId: 'list-1',
            userId: mockAdmin.id,
            role: 'admin',
            user: mockAdmin,
            createdAt: new Date(),
            updatedAt: new Date(),
          } as any,
        ],
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      const members = getAllListMembers(list)

      expect(members).toHaveLength(2) // owner + admin
      expect(members.find(m => m.id === mockAdmin.id)).toMatchObject({
        id: mockAdmin.id,
        role: 'admin',
        isOwner: false,
        isAdmin: true,
        isMember: false,
      })
    })

    it('should return admin from listMembers WITHOUT user relation loaded (CRITICAL FIX)', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Test List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        listMembers: [
          {
            id: 'lm-1',
            listId: 'list-1',
            userId: mockAdmin.id, // Only userId, no user relation
            role: 'admin',
            // user: undefined - not loaded
            createdAt: new Date(),
            updatedAt: new Date(),
          } as any,
        ],
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      const members = getAllListMembers(list)

      expect(members).toHaveLength(2) // owner + admin
      const adminMember = members.find(m => m.id === mockAdmin.id)
      expect(adminMember).toBeDefined()
      expect(adminMember).toMatchObject({
        id: mockAdmin.id,
        role: 'admin',
        isOwner: false,
        isAdmin: true,
        isMember: false,
      })
    })

    it('should return member from listMembers WITHOUT user relation loaded', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Test List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        listMembers: [
          {
            id: 'lm-1',
            listId: 'list-1',
            userId: mockMember.id,
            role: 'member',
            // user: undefined - not loaded
            createdAt: new Date(),
            updatedAt: new Date(),
          } as any,
        ],
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      const members = getAllListMembers(list)

      expect(members).toHaveLength(2) // owner + member
      const memberEntry = members.find(m => m.id === mockMember.id)
      expect(memberEntry).toBeDefined()
      expect(memberEntry).toMatchObject({
        id: mockMember.id,
        role: 'member',
        isOwner: false,
        isAdmin: false,
        isMember: true,
      })
    })
  })

  describe('Deduplication', () => {
    it('should not duplicate owner if in admins array', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Test List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        admins: [mockOwner], // Owner is also in admins
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      const members = getAllListMembers(list)

      expect(members).toHaveLength(1)
      expect(members[0].role).toBe('owner') // Should be owner, not admin
    })

    it('should not duplicate members across old and new systems', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Test List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        members: [mockMember], // OLD system
        listMembers: [
          {
            id: 'lm-1',
            listId: 'list-1',
            userId: mockMember.id, // NEW system - same user
            role: 'member',
            user: mockMember,
            createdAt: new Date(),
            updatedAt: new Date(),
          } as any,
        ],
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      const members = getAllListMembers(list)

      expect(members).toHaveLength(2) // owner + member (not duplicated)
      expect(members.filter(m => m.id === mockMember.id)).toHaveLength(1)
    })
  })
})

describe('List Member Utils - getListMemberIds', () => {
  // AWTD-1348: an owner with no ListMember row (the normal case for a list you
  // created) was left out of every SSE / cache fanout whose query loaded
  // `ownerId` but not the `owner` relation.
  it('includes the owner from ownerId when the owner relation is not loaded (AWTD-1348)', () => {
    const ids = getListMemberIds({
      ownerId: 'owner-1',
      listMembers: [{ userId: 'member-1' }],
      project: null,
    })

    expect(ids).toEqual(['owner-1', 'member-1'])
  })

  it("includes the project's owner and members, once each (ADEV-1580)", () => {
    const ids = getListMemberIds({
      ownerId: 'owner-1',
      listMembers: [{ userId: 'member-1' }],
      project: { ownerId: 'project-owner', members: [{ userId: 'member-1' }, { userId: 'project-member' }] },
    })

    expect(ids).toEqual(['owner-1', 'member-1', 'project-owner', 'project-member'])
  })

  it('lists an owner who also has a member row once (AWTD-1348)', () => {
    const ids = getListMemberIds({
      ownerId: 'owner-1',
      listMembers: [{ userId: 'owner-1' }, { userId: 'member-1' }],
      project: null,
    })

    expect(ids).toEqual(['owner-1', 'member-1'])
  })

  it('does not add the owner twice when both owner and ownerId are present', () => {
    const ids = getListMemberIds({
      ownerId: 'owner-1',
      owner: { id: 'owner-1' },
      listMembers: [],
      project: null,
    })

    expect(ids).toEqual(['owner-1'])
  })
})

describe('List Member Utils - Permission Checks', () => {
  const mockOwner: User = buildUser({
    id: 'owner-1',
    email: 'owner@example.com',
    name: 'Owner User',
  })

  const mockAdmin: User = buildUser({
    id: 'admin-1',
    email: 'admin@example.com',
    name: 'Admin User',
  })

  const mockMember: User = buildUser({
    id: 'member-1',
    email: 'member@example.com',
    name: 'Member User',
  })

  const mockNonMember: User = buildUser({
    id: 'non-member-1',
    email: 'nonmember@example.com',
    name: 'Non Member',
  })

  describe('isListAdminOrOwner', () => {
    it('should return true for owner', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Test List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      expect(isListAdminOrOwner(list, mockOwner.id)).toBe(true)
    })

    it('should return true for admin (via NEW system without user relation)', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Test List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        listMembers: [
          {
            id: 'lm-1',
            listId: 'list-1',
            userId: mockAdmin.id,
            role: 'admin',
            // No user relation loaded
            createdAt: new Date(),
            updatedAt: new Date(),
          } as any,
        ],
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      expect(isListAdminOrOwner(list, mockAdmin.id)).toBe(true)
    })

    it('should return false for regular member', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Test List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        members: [mockMember],
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      expect(isListAdminOrOwner(list, mockMember.id)).toBe(false)
    })

    it('should return false for non-member', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Test List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      expect(isListAdminOrOwner(list, mockNonMember.id)).toBe(false)
    })
  })

  describe('hasListAccess', () => {
    it('should return true for admin via NEW system without user relation', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Test List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        listMembers: [
          {
            id: 'lm-1',
            listId: 'list-1',
            userId: mockAdmin.id,
            role: 'admin',
            createdAt: new Date(),
            updatedAt: new Date(),
          } as any,
        ],
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      expect(hasListAccess(list, mockAdmin.id)).toBe(true)
    })

    it('should return false for non-member', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Test List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      expect(hasListAccess(list, mockNonMember.id)).toBe(false)
    })
  })

  describe('canAccessList', () => {
    it('should allow anyone to access public list', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Public List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        privacy: 'PUBLIC',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      expect(canAccessList(list, mockNonMember.id)).toBe(true)
      expect(canAccessList(list, undefined)).toBe(true)
    })

    it('should only allow members to access private list', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Private List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      expect(canAccessList(list, mockOwner.id)).toBe(true)
      expect(canAccessList(list, mockNonMember.id)).toBe(false)
      expect(canAccessList(list, undefined)).toBe(false)
    })
  })

  // getUserListRole was a dead export (0 call sites) duplicating
  // getUserRoleInList, which handles owners on payloads carrying ownerId with
  // no member row. It is gone; these keep its cases against the survivor.
  describe('role lookup', () => {
    it('should return admin for user in listMembers without user relation', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Test List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        listMembers: [
          {
            id: 'lm-1',
            listId: 'list-1',
            userId: mockAdmin.id,
            role: 'admin',
            createdAt: new Date(),
            updatedAt: new Date(),
          } as any,
        ],
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      expect(getUserRoleInList({ id: mockAdmin.id }, list as never)).toBe('admin')
    })

    it('should return null for non-member', () => {
      const list: TaskList = {
        id: 'list-1',
        name: 'Test List',
        ownerId: mockOwner.id,
        owner: mockOwner,
        privacy: 'PRIVATE',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskList

      expect(getUserRoleInList({ id: mockNonMember.id }, list as never)).toBeNull()
    })
  })

})
