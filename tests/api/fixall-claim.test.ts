import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

vi.mock("@/lib/api-auth-middleware", () => {
  class UnauthorizedError extends Error {}
  class ForbiddenError extends Error {}
  return {
    authenticateAPI: vi.fn(),
    requireScopes: vi.fn(),
    requireTaskAccess: vi.fn(),
    UnauthorizedError,
    ForbiddenError,
  }
})

vi.mock("@/lib/prisma", () => ({
  prisma: {
    // ADEV-1378: the caller has no agent of their own, so the shared one claims.
    user: { findUnique: vi.fn(), findMany: vi.fn(async () => []) },
    task: { updateMany: vi.fn(), findUnique: vi.fn() },
    projectKeyAlias: { findUnique: vi.fn() },
    comment: { create: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock("@/services/agent-presence.service", () => ({ recordAgentHeartbeat: vi.fn() }))
vi.mock("@/services/agent-claim-origin.service", () => ({ postClaimOriginComment: vi.fn() }))

import { POST } from "@/app/api/v1/tasks/[id]/claim-fixall/route"
import { recordAgentHeartbeat } from "@/services/agent-presence.service"
import { postClaimOriginComment } from "@/services/agent-claim-origin.service"
import { authenticateAPI, requireTaskAccess } from "@/lib/api-auth-middleware"
import { prisma } from "@/lib/prisma"
import { BRAND } from '@/lib/brand/config'

const TASK_ID = "11111111-1111-4111-8111-111111111111"
const params = Promise.resolve({ id: TASK_ID })

function request(body: unknown) {
  return new NextRequest(`http://localhost/api/v1/tasks/${TASK_ID}/claim-fixall`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

describe("POST /api/v1/tasks/:id/claim-fixall", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(authenticateAPI).mockResolvedValue({
      userId: "owner-1",
      source: "oauth",
      scopes: ["tasks:write"],
    } as never)
    vi.mocked(requireTaskAccess).mockResolvedValue(undefined)
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "copilot-1",
      email: `copilot@${BRAND.agentEmailDomain}`,
      isAIAgent: true,
      isActive: true,
    } as never)
    vi.mocked(prisma.$transaction).mockImplementation(async work => {
      if (typeof work !== 'function') throw new Error('Expected an interactive transaction')
      return work(prisma)
    })
  })

  it("claims through one conditional update when the queue state still matches", async () => {
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })

    const response = await POST(request({
      action: "ready",
      commentWatermark: null,
    }), { params })

    expect(response.status).toBe(200)
    expect(prisma.task.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      // Ready in the where, Doing in the data: that pairing is what makes the
      // claim exclusive, so a second concurrent claim matches nothing.
      data: { assigneeId: "copilot-1", statusRole: "doing" },
      where: expect.objectContaining({
        id: TASK_ID,
        completed: false,
        OR: [{ assigneeId: null }, { assigneeId: "copilot-1" }],
        statusRole: "ready",
      }),
    }))
  })

  it("ADEV-570: a successful claim is a sign of life on the board; a lost race is not", async () => {
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })
    await POST(request({ action: "ready", commentWatermark: null }), { params })
    expect(recordAgentHeartbeat).toHaveBeenCalledWith({ agentId: "copilot-1", taskId: TASK_ID })

    vi.mocked(recordAgentHeartbeat).mockClear()
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 0 })
    await POST(request({ action: "ready", commentWatermark: null }), { params })
    expect(recordAgentHeartbeat).not.toHaveBeenCalled()
  })

  it("ADEV-676: a claim posts its device and session as the agent; a lost race posts nothing", async () => {
    const run = "https://github.com/Graceful-Tools/astrid-web/actions/runs/47754312566"
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })
    await POST(request({ action: "ready", commentWatermark: null, device: "cloud", session: "run 47754312566 · slot 2", sessionUrl: run }), { params })
    expect(postClaimOriginComment).toHaveBeenCalledWith({
      taskId: TASK_ID,
      agentId: "copilot-1",
      origin: expect.objectContaining({ device: "cloud", session: "run 47754312566 · slot 2", sessionUrl: run }),
    })

    vi.mocked(postClaimOriginComment).mockClear()
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 0 })
    await POST(request({ action: "ready", commentWatermark: null, device: "cloud" }), { params })
    expect(postClaimOriginComment).not.toHaveBeenCalled()
  })

  it("ADEV-676: the labels are never a gate: bad ones are dropped and the claim succeeds", async () => {
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })
    const response = await POST(request({ action: "ready", commentWatermark: null, device: 42, sessionUrl: "https://evil.example" }), { params })
    expect(response.status).toBe(200)
    const { origin } = vi.mocked(postClaimOriginComment).mock.calls.at(-1)![0]
    expect(origin).not.toHaveProperty("device")
    expect(origin).not.toHaveProperty("sessionUrl")
  })

  it("AWTD-1555 characterization: preserves the legacy success response", async () => {
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })

    const response = await POST(request({
      action: "ready",
      commentWatermark: null,
    }), { params })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      claimed: true,
      taskId: TASK_ID,
      assigneeEmail: `copilot@${BRAND.agentEmailDomain}`,
      agent: "copilot",
      action: "ready",
    })
  })

  it("AWTD-1555 characterization: preserves the legacy conflict response", async () => {
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 0 })

    const response = await POST(request({
      action: "ready",
      commentWatermark: null,
    }), { params })

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: "Task changed after queue selection and was not claimed",
    })
  })

  it("claims for the harness that asked, not always for Copilot", async () => {
    // A Claude Code loop claiming as Copilot would assign its own work to a
    // different harness. Before this the identity was a module constant, which
    // is why the local loops could not use this endpoint at all.
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "claude-1",
      email: `claude@${BRAND.agentEmailDomain}`,
      isAIAgent: true,
      isActive: true,
    } as never)
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })

    const response = await POST(request({ action: "ready", agent: "claude" }), { params })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      claimed: true,
      agent: "claude",
      assigneeEmail: `claude@${BRAND.agentEmailDomain}`,
    })

    expect(prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: `claude@${BRAND.agentEmailDomain}` } }),
    )
    expect(prisma.task.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { assigneeId: "claude-1", statusRole: "doing" },
    }))
  })

  it('AWTD-1383: recovery cannot park a task after its owner, version or comments changed', async () => {
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 0 })
    const version = '2026-10-25T10:00:00Z'
    const listId = 'a623f322-4c3c-49b5-8a94-d2d9f00c82ba'
    const response = await POST(request({
      action: 'pause', agent: 'copilot', listId, taskVersion: version, commentWatermark: version,
    }), { params })
    expect(response.status).toBe(409)
    expect(prisma.task.updateMany).toHaveBeenCalledWith({
      where: {
        id: TASK_ID, completed: false, assigneeId: 'copilot-1', statusRole: 'doing',
        updatedAt: new Date(version), lists: { some: { id: { in: [listId] } } },
        comments: { none: { updatedAt: { gt: new Date(version) } } },
      },
      // Paused work needs a person: the Inbox, still the agent's (never condition-less Waiting).
      data: { assigneeId: 'copilot-1', statusRole: null },
    })
  })

  it('AWTD-1383: commits native ownership with the claim, never after a lost race', async () => {
    const body = { action: 'ready', agent: 'copilot', listId: 'a623f322-4c3c-49b5-8a94-d2d9f00c82ba',
      nativeDispatch: { repository: 'Graceful-Tools/astrid-web', issueNumber: 17 } }
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })
    expect((await POST(request(body), { params })).status).toBe(200)
    expect(prisma.$transaction).toHaveBeenCalledOnce()
    expect(prisma.comment.create).toHaveBeenCalledWith({ data: {
      taskId: TASK_ID, authorId: 'copilot-1',
      content: `NATIVE-COPILOT-CLAIM: ${JSON.stringify({ listId: body.listId, taskId: TASK_ID, ...body.nativeDispatch })}`,
    } })
    vi.mocked(prisma.comment.create).mockClear()
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 0 })
    expect((await POST(request(body), { params })).status).toBe(409)
    expect(prisma.comment.create).not.toHaveBeenCalled()
  })

  it('AWTD-1432: puts a handed-off Ready task back in Doing instead of claiming it again', async () => {
    // Fixed in #601, handed off with this marker, then found back in Ready by
    // the next run, which fixed it a second time in #603. Finished work awaiting
    // its deploy belongs in Doing (R6), not Waiting.
    vi.mocked(prisma.task.findUnique).mockResolvedValue({
      comments: [
        { content: 'Picked it up.', createdAt: new Date('2026-10-30T21:30:00Z') },
        { content: 'PR: #601\n\nAWAITING-DEPLOY: 3d0392a40187c84be7d91e77048de22c429c09ea', createdAt: new Date('2026-10-30T21:51:17Z') },
      ],
    } as never)
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })

    const response = await POST(request({ action: 'ready', commentWatermark: null }), { params })

    expect(response.status).toBe(409)
    expect((await response.json()).error).toContain('3d0392a40187c84be7d91e77048de22c429c09ea')
    expect(prisma.task.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: TASK_ID, completed: false, statusRole: 'ready' }),
      data: { statusRole: 'doing' },
    }))
    // The note repeats the marker, so it stays the newest one: land-and-deploy
    // still finds the commit, and a second claim is refused the same way.
    expect(prisma.comment.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      taskId: TASK_ID,
      authorId: 'copilot-1',
      content: expect.stringMatching(/^AWAITING-DEPLOY: 3d0392a40187c84be7d91e77048de22c429c09ea$/m),
    }) })
  })

  it('ADEV-468: a parked handoff nobody holds goes to the claiming agent, so the ship bot can land it', async () => {
    // ADEV-452: the lease expired and the release unassigned it; the refused claim parked it in
    // Doing with nobody on it, and cloudHandoffEligible (assignee = branch's agent) held its PR.
    vi.mocked(prisma.task.findUnique).mockResolvedValue({
      comments: [{ content: 'AWAITING-DEPLOY: fcddecde462dc0270c201f5eddccba741e4102bd', createdAt: new Date('2026-11-29T18:14:34Z') }],
    } as never)
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })

    expect((await POST(request({ action: 'ready', commentWatermark: null }), { params })).status).toBe(409)

    expect(prisma.task.updateMany).toHaveBeenCalledWith({
      where: { id: TASK_ID, assigneeId: null },
      data: { assigneeId: 'copilot-1' },
    })
  })

  it('ADEV-468: a parked handoff someone holds keeps its assignee', async () => {
    vi.mocked(prisma.task.findUnique).mockResolvedValue({
      comments: [{ content: 'AWAITING-DEPLOY: fcddecde462dc0270c201f5eddccba741e4102bd', createdAt: new Date('2026-11-29T18:14:34Z') }],
    } as never)
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })

    await POST(request({ action: 'ready', commentWatermark: null }), { params })

    // Only an unassigned task matches the second write; nothing writes any other assignee.
    for (const [args] of vi.mocked(prisma.task.updateMany).mock.calls) {
      const data = (args as { data: Record<string, unknown>; where: Record<string, unknown> })
      if ('assigneeId' in data.data) expect(data.where.assigneeId).toBeNull()
    }
  })

  it('ADEV-480: refuses a Ready claim while an open PR already carries the task, and parks it in Doing', async () => {
    vi.mocked(prisma.task.findUnique).mockResolvedValue({
      comments: [
        { content: 'Opened pull request [#1130 x](https://g/1130).', remoteNodeId: 'astrid:pr:PR_a:opened',
          createdAt: new Date('2026-11-29T18:14:27Z'), author: null },
      ],
    } as never)
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })

    const response = await POST(request({ action: 'ready', commentWatermark: null }), { params })

    expect(response.status).toBe(409)
    expect((await response.json()).error).toContain('#1130')
    expect(prisma.task.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: TASK_ID, completed: false, statusRole: 'ready' }),
      data: { statusRole: 'doing' },
    }))
    expect(prisma.comment.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      taskId: TASK_ID, content: expect.stringContaining('#1130 is still open'),
    }) })
  })

  it('ADEV-480: claims normally once that PR has merged', async () => {
    vi.mocked(prisma.task.findUnique).mockResolvedValue({
      comments: [
        { content: 'Opened pull request [#9 x](https://g/9).', remoteNodeId: 'astrid:pr:PR_a:opened',
          createdAt: new Date('2026-11-29T10:00:00Z'), author: null },
        { content: 'Merged pull request [#9 x](https://g/9) into `main`.', remoteNodeId: 'astrid:pr:PR_a:merged',
          createdAt: new Date('2026-11-29T11:00:00Z'), author: null },
      ],
    } as never)
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })

    expect((await POST(request({ action: 'ready', commentWatermark: null }), { params })).status).toBe(200)
  })

  it('AWTD-1432: claims a handed-off task once someone has commented since the handoff', async () => {
    vi.mocked(prisma.task.findUnique).mockResolvedValue({
      comments: [
        { content: 'AWAITING-DEPLOY: 3d0392a40187c84be7d91e77048de22c429c09ea', createdAt: new Date('2026-10-30T21:51:17Z') },
        { content: 'That fix is wrong, the reload still lands on the list. Redo it.', createdAt: new Date('2026-10-31T08:00:00Z') },
      ],
    } as never)
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })

    const response = await POST(request({ action: 'ready', commentWatermark: null }), { params })

    expect(response.status).toBe(200)
    expect(prisma.task.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { assigneeId: 'copilot-1', statusRole: 'doing' },
    }))
    // The redo claim marks the new attempt, so the old handoff stops reading as
    // finished work (the release would otherwise skip a retry that died).
    expect(prisma.comment.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      taskId: TASK_ID, authorId: 'copilot-1',
      content: expect.stringMatching(/^🔁 Claimed again to redo it: .*3d0392a40187/),
    }) })
  })

  it('a redo claim that loses the race leaves no note', async () => {
    vi.mocked(prisma.task.findUnique).mockResolvedValue({
      comments: [
        { content: 'Redo it.', createdAt: new Date('2026-10-31T08:00:00Z') },
        { content: 'AWAITING-DEPLOY: 3d0392a40187c84be7d91e77048de22c429c09ea', createdAt: new Date('2026-10-30T21:51:17Z') },
      ],
    } as never)
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 0 })
    expect((await POST(request({ action: 'ready', commentWatermark: null }), { params })).status).toBe(409)
    expect(prisma.comment.create).not.toHaveBeenCalled()
  })

  it("rejects a mailbox that is not a fixall harness", async () => {
    const response = await POST(request({ action: "ready", agent: "jonparis" }), { params })

    expect(response.status).toBe(400)
    expect(prisma.task.updateMany).not.toHaveBeenCalled()
  })

  it("returns conflict instead of overwriting a task changed after queue selection", async () => {
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 0 })

    const response = await POST(request({ action: "ready", commentWatermark: null }), { params })

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: "Task changed after queue selection and was not claimed",
    })
  })

  it('atomically resumes only the exact human reply to an agent-owned handback (Inbox → Doing, R4)', async () => {
      const createdAt = new Date('2026-10-25T10:00:00Z')
      const updatedAt = new Date('2026-10-25T11:00:00Z')
      const resume = {
        listId: 'a623f322-4c3c-49b5-8a94-d2d9f00c82ba', assigneeId: 'human',
        handbackCommentId: 'question', replyCommentId: 'reply', commentWatermark: updatedAt.toISOString(),
      }
      const row = {
        completed: false, statusRole: null, assigneeId: 'human', updatedAt,
        assignee: { isAIAgent: false }, lists: [{ id: resume.listId }],
        comments: [
          { id: 'reply', authorId: 'human', author: { isAIAgent: false },
            content: 'Use existing behaviour', createdAt: updatedAt, updatedAt },
          { id: 'question', authorId: 'copilot-1', author: { isAIAgent: true },
            content: 'Which behaviour?\nAGENT-HANDBACK: copilot', createdAt, updatedAt: createdAt },
        ],
      }
      vi.mocked(prisma.task.findUnique).mockResolvedValue(row as never)
      vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })
      const body = { action: 'resume', agent: 'copilot', resume, commentWatermark: resume.commentWatermark }
      expect((await POST(request(body), { params })).status).toBe(200)
      expect(prisma.task.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        // A resume also clears whatever put the task in front of a person (stuck task escalation).
        data: { assigneeId: 'copilot-1', statusRole: 'doing', attentionReason: null, attentionAt: null },
        where: expect.objectContaining({
          statusRole: null, assigneeId: 'human', updatedAt,
          lists: { some: { id: resume.listId } },
          AND: expect.arrayContaining([{ comments: { none: { updatedAt: { gt: updatedAt } } } }]),
        }),
      }))
      vi.mocked(prisma.task.updateMany).mockClear()
      expect((await POST(request({ ...body, resume: { ...resume, replyCommentId: 'stale' } }), { params })).status).toBe(409)
      expect(prisma.task.updateMany).not.toHaveBeenCalled()
      vi.mocked(prisma.task.findUnique).mockResolvedValue({
        ...row, comments: [row.comments[0], { ...row.comments[1], authorId: 'spoof' }],
      } as never)
      expect((await POST(request(body), { params })).status).toBe(409)
      expect(prisma.task.updateMany).not.toHaveBeenCalled()
      // A handback still parked in Waiting is not resumable: Waiting is date/task waits only.
      vi.mocked(prisma.task.findUnique).mockResolvedValue({ ...row, statusRole: 'waiting' } as never)
      expect((await POST(request(body), { params })).status).toBe(409)
      expect(prisma.task.updateMany).not.toHaveBeenCalled()
  })

  it("ADEV-264: resolves a task identifier to its id before the access check and claim", async () => {
    vi.mocked(prisma.task.findUnique).mockResolvedValueOnce({ id: TASK_ID } as never)
    vi.mocked(prisma.task.updateMany).mockResolvedValue({ count: 1 })

    const response = await POST(request({ action: "ready", commentWatermark: null }), {
      params: Promise.resolve({ id: "ADEV-262" }),
    })

    expect(prisma.task.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { identifier: "ADEV-262" } }))
    expect(requireTaskAccess).toHaveBeenCalledWith("owner-1", TASK_ID)
    expect(response.status).toBe(200)
    expect((await response.json()).taskId).toBe(TASK_ID)
  })

  it("ADEV-264: an identifier that matches no task is a 404, not a 403", async () => {
    vi.mocked(prisma.task.findUnique).mockResolvedValue(null)
    vi.mocked(prisma.projectKeyAlias.findUnique).mockResolvedValue(null)

    const response = await POST(request({ action: "ready" }), { params: Promise.resolve({ id: "ADEV-99999" }) })

    expect(response.status).toBe(404)
    expect(prisma.task.updateMany).not.toHaveBeenCalled()
  })
})
