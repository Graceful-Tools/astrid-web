#!/usr/bin/env npx tsx

/**
 * Attach one or more images to a task as an ATTACHMENT comment, for loops that
 * drive the board by script (ADEV-559). Twin of download-task-attachment.ts.
 *
 * Usage: npx tsx scripts/upload-task-attachment.ts <task id or identifier> <file...> [--caption "..."] [--agent <mailbox>]
 *
 * Mints a ticket (POST /api/v1/tasks/:id/attachment-uploads, scope comments:write),
 * PUTs the bytes, prints the comment id. Re-running with the same files is
 * idempotent: the request id is derived from the task and the file hash.
 * Uses fetch and node:fs only, so it runs on Windows.
 */

import { readFileSync } from 'fs'
import { basename } from 'path'
import { loadScriptEnv } from './lib/load-env'
import { resolveAgentAuthorId } from './lib/agent-author'
import { attachmentClientRequestId, imageMimeTypeFor, parseUploadArgs } from './lib/upload-attachment-args'

loadScriptEnv()

const BASE_URL = process.env.ASTRID_API_URL || 'https://astrid.cc'

async function main() {
  let args: ReturnType<typeof parseUploadArgs>
  try {
    args = parseUploadArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`❌ ${(error as Error).message}`)
    process.exit(1)
  }

  const clientId = process.env.ASTRID_OAUTH_CLIENT_ID
  const clientSecret = process.env.ASTRID_OAUTH_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    console.error('❌ OAuth credentials not found in the environment')
    process.exit(1)
  }

  // Read every file first so a typo fails before anything is posted.
  const files = args.files.map(path => {
    const fileName = basename(path.replace(/\\/g, '/'))
    const mimeType = imageMimeTypeFor(fileName)
    if (!mimeType) throw new Error(`${fileName}: only png, jpg, gif and webp images can be attached`)
    return { fileName, mimeType, bytes: new Uint8Array(readFileSync(path)) }
  })

  const tokenResponse = await fetch(`${BASE_URL}/api/v1/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
  })
  if (!tokenResponse.ok) {
    console.error('❌ Failed to obtain access token')
    process.exit(1)
  }
  const { access_token } = await tokenResponse.json()
  const aiAgentId = await resolveAgentAuthorId({ mailbox: args.mailbox, accessToken: access_token })

  let failed = false
  for (const [index, file] of files.entries()) {
    // The caption goes on the first image only; the rest are bare attachments.
    const caption = index === 0 ? args.caption : undefined
    const mint = await fetch(`${BASE_URL}/api/v1/tasks/${encodeURIComponent(args.task)}/attachment-uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OAuth-Token': access_token },
      body: JSON.stringify({
        fileName: file.fileName,
        mimeType: file.mimeType,
        ...(caption ? { caption } : {}),
        ...(aiAgentId ? { aiAgentId } : {}),
        clientRequestId: attachmentClientRequestId(args.task, file.bytes),
      }),
    })
    if (!mint.ok) {
      console.error(`❌ ${file.fileName}: could not start upload (HTTP ${mint.status}) ${await mint.text()}`)
      failed = true
      continue
    }
    const { upload } = (await mint.json()) as { upload: { url: string; headers: Record<string, string> } }

    const put = await fetch(upload.url, { method: 'PUT', headers: upload.headers, body: file.bytes })
    if (!put.ok) {
      console.error(`❌ ${file.fileName}: upload failed (HTTP ${put.status}) ${await put.text()}`)
      failed = true
      continue
    }
    const result = (await put.json()) as { comment: { id: string }; meta?: { idempotent?: boolean } }
    console.log(`${result.comment.id}${result.meta?.idempotent ? ' (already attached)' : ''}`)
  }
  if (failed) process.exit(1)
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
