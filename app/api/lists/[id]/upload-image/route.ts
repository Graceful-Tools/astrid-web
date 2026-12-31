import { NextRequest, NextResponse } from "next/server"
import { getUnifiedSession } from "@/lib/session-utils"
import { prisma } from "@/lib/prisma"
import type { RouteContextParams } from "@/types/next"
import { createLogger } from '@/lib/logger'
import { hideProjectAddresses } from '@/lib/project-addresses'
import { validateUploadFile, IMAGE_FILE_TYPES } from '@/lib/upload-validation'
import { canUserManageList, PROJECT_ACCESS_INCLUDE } from "@/lib/list-permissions"
import { pickDefaultAssignee, resolveDefaultAssignees } from "@/lib/default-assignee"
import { updateListWithSideEffects } from "@/services/list-update.service"
import { safeUserSelect } from "@/lib/user-select"

const log = createLogger('lists.[id].upload-image')


export async function POST(
  request: NextRequest,
  context: RouteContextParams<{ id: string }>
) {
  try {
    const session = await getUnifiedSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { id: listId } = await context.params
    const formData = await request.formData()
    const file = formData.get('image') as File

    if (!file || file.size === 0) {
      return NextResponse.json({ error: "Image file is required" }, { status: 400 })
    }

    // Validate file extension and MIME type
    const validation = validateUploadFile(file, IMAGE_FILE_TYPES)
    if (!validation.valid) {
      return NextResponse.json({ error: validation.error }, { status: 400 })
    }

    // Convert file to base64 data URL for storing in database
    const bytes = await file.arrayBuffer()
    const buffer = Buffer.from(bytes)
    const base64 = buffer.toString('base64')
    // file.type is the VALIDATED mime here: validateUploadFile only
    // succeeds when file.type is in the allowlist for this extension, which
    // is exactly what the old local helper returned as `mimeType`.
    const imageUrl = `data:${file.type};base64,${base64}`

    // Get the list and verify permissions
    const list = await prisma.taskList.findUnique({
      where: { id: listId },
      include: {
        owner: { select: safeUserSelect },
        listMembers: {
          include: {
            user: { select: safeUserSelect }
          }
        },
        // A project owner/admin manages the project's lists too (AWTD-1321).
        ...PROJECT_ACCESS_INCLUDE,
      },
    })

    if (!list) {
      return NextResponse.json({ error: "List not found" }, { status: 404 })
    }

    // Check if user can manage the list (owner or admin).
    if (!canUserManageList({ id: session.user.id }, list as never)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 })
    }

    // Update the list with the new image URL
    // The saved row also carries the roster, the project's people and the pending invites, tokens
    // included. This response never had them.
    const { listMembers: _listMembers, listInvites: _listInvites, project: _project, ...updatedList } = await updateListWithSideEffects({
      before: list,
      data: { imageUrl },
      actor: { id: session.user.id, name: session.user.name },
    })

    const defaultAssignees = await resolveDefaultAssignees([updatedList])

    const listWithDefaultAssignee = {
      ...updatedList,
      defaultAssignee: pickDefaultAssignee(updatedList.defaultAssigneeId, defaultAssignees)
    }

    return NextResponse.json({
      success: true,
      imageUrl: listWithDefaultAssignee.imageUrl,
      list: await hideProjectAddresses(session.user.id, listWithDefaultAssignee)
    })

  } catch (error) {
    log.error({ err: error }, "Error uploading list image:")
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
