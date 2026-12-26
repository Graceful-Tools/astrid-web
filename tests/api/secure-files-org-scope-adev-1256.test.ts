/**
 * ADEV-1256: attachment downloads apply the organization rule for public lists (ADEV-886).
 * An outsider with a file id must not open an attachment on a public list inside an
 * organization's project; a member can, and a personal public list stays open to everyone.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { mockPrisma } from '@/tests/setup'

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }))
vi.mock('@/lib/auth-config', () => ({ authConfig: {} }))
vi.mock('@/lib/ai/ensure-agent-user', () => ({ ensureAgentUser: vi.fn() }))
vi.mock('@/lib/session-utils', () => ({ getUnifiedSession: vi.fn() }))
vi.mock('@/lib/secure-storage', () => ({
  generateSignedDownloadUrl: vi.fn(),
  uploadFileToBlob: vi.fn(),
  deleteFile: vi.fn(),
}))
vi.mock('@/lib/public-list-org-access', () => ({ getUserInstallationIds: vi.fn() }))

import { getUnifiedSession } from '@/lib/session-utils'
import { generateSignedDownloadUrl } from '@/lib/secure-storage'
import { getUserInstallationIds } from '@/lib/public-list-org-access'
import { GET } from '@/app/api/secure-files/[fileId]/route'

const FILE_ID = '2f4c5de7-fe36-4ad1-8f48-f9d3e1efd493'
const ORG = 4242

const publicList = (githubInstallationId: number | null) => ({
  id: 'list-public',
  privacy: 'PUBLIC',
  publicListType: 'copy_only',
  ownerId: 'someone-else',
  owner: { id: 'someone-else' },
  listMembers: [],
  project: githubInstallationId === null ? null : { githubInstallationId },
})

const file = (githubInstallationId: number | null) => ({
  id: FILE_ID,
  uploadedBy: 'someone-else',
  blobUrl: 'https://blob.example/a.png',
  originalName: 'a.png',
  mimeType: 'image/png',
  fileSize: 1,
  taskId: 'task-1',
  listId: null,
  commentId: null,
  chatMessageId: null,
  task: { id: 'task-1', assigneeId: null, creatorId: 'someone-else', lists: [publicList(githubInstallationId)] },
  list: null,
  comment: null,
  chatMessage: null,
})

const get = () =>
  GET(
    new NextRequest(`http://localhost:3000/api/secure-files/${FILE_ID}`) as never,
    { params: Promise.resolve({ fileId: FILE_ID }) } as never
  )

beforeEach(() => {
  vi.mocked(getUnifiedSession).mockReset().mockResolvedValue({ user: { id: 'stranger' } } as never)
  vi.mocked(generateSignedDownloadUrl).mockReset().mockResolvedValue('https://blob.example/a.png?signed=1')
  mockPrisma.secureFile.findUnique.mockReset()
})

describe('GET /api/secure-files/[fileId] on a public list (ADEV-1256)', () => {
  it('refuses an outsider an attachment on a list inside an organization', async () => {
    vi.mocked(getUserInstallationIds).mockResolvedValue([])
    mockPrisma.secureFile.findUnique.mockResolvedValue(file(ORG))
    expect((await get()).status).toBe(403)
  })

  it('serves it to a member of that organization', async () => {
    vi.mocked(getUserInstallationIds).mockResolvedValue([ORG])
    mockPrisma.secureFile.findUnique.mockResolvedValue(file(ORG))
    expect((await get()).status).toBe(307)
  })

  it('keeps an ordinary personal public list open to everyone', async () => {
    vi.mocked(getUserInstallationIds).mockResolvedValue([])
    mockPrisma.secureFile.findUnique.mockResolvedValue(file(null))
    expect((await get()).status).toBe(307)
  })
})
