/**
 * Arguments and idempotency key for scripts/upload-task-attachment.ts (ADEV-559).
 *
 * `<task> <file...> [--caption "..."] [--agent <mailbox>]`, flags accepted anywhere.
 * Nothing here touches a shell or a path separator, so it behaves the same on Windows.
 */
import { createHash } from 'crypto'

const USAGE =
  'Usage: npx tsx scripts/upload-task-attachment.ts <task id or identifier> <file...> [--caption "..."] [--agent <mailbox>]'

export type UploadAttachmentArgs = { task: string; files: string[]; caption?: string; mailbox: string }

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

export function parseUploadArgs(argv: string[]): UploadAttachmentArgs {
  let mailbox = 'claude'
  let caption: string | undefined
  const positional: string[] = []
  const valueOf = (flag: string, i: number) => {
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value. ${USAGE}`)
    return value
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--agent') mailbox = valueOf(arg, i++)
    else if (arg.startsWith('--agent=')) mailbox = arg.slice('--agent='.length)
    else if (arg === '--caption') caption = valueOf(arg, i++)
    else if (arg.startsWith('--caption=')) caption = arg.slice('--caption='.length)
    else if (arg.startsWith('--')) throw new Error(`Unknown flag ${arg}. ${USAGE}`)
    else positional.push(arg)
  }
  const [task, ...files] = positional
  if (!task || files.length === 0) throw new Error(USAGE)
  if (!mailbox.trim()) throw new Error(`--agent needs a mailbox. ${USAGE}`)
  return { task, files, ...(caption ? { caption } : {}), mailbox }
}

/**
 * Same bytes → same key, so a re-run replays the first comment. No task in it: the
 * server already namespaces the key by task, and adding the task pushed a full uuid's
 * key past the 128-character comment limit (ADEV-613).
 */
export function attachmentClientRequestId(bytes: Uint8Array): string {
  return `upload:${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}`
}

/** Extension → image MIME type, or null when the server would refuse it. */
export function imageMimeTypeFor(fileName: string): string | null {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
  return MIME_BY_EXT[ext] ?? null
}
