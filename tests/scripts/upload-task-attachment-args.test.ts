/** ADEV-559: scripts/upload-task-attachment.ts argument handling and idempotency key. */
import { describe, expect, it } from 'vitest'
import { attachmentClientRequestId, imageMimeTypeFor, parseUploadArgs } from '../../scripts/lib/upload-attachment-args'
import { parseClientRequestId } from '@/lib/comment-idempotency'
import { taskAttachmentCommentKey } from '@/lib/task-attachment-key'

describe('parseUploadArgs (ADEV-559)', () => {
  it('takes several files and defaults the mailbox', () => {
    expect(parseUploadArgs(['ADEV-1', 'a.png', 'b.png'])).toEqual({ task: 'ADEV-1', files: ['a.png', 'b.png'], mailbox: 'claude' })
  })
  it('takes flags anywhere, in both forms', () => {
    expect(parseUploadArgs(['--caption', 'Mac', 't', 'a.png', '--agent=codex'])).toEqual({
      task: 't', files: ['a.png'], caption: 'Mac', mailbox: 'codex',
    })
    expect(parseUploadArgs(['t', 'a.png', '--caption=Win']).caption).toBe('Win')
  })
  it('keeps Windows paths whole', () => {
    expect(parseUploadArgs(['t', 'C:\\shots\\a.png']).files).toEqual(['C:\\shots\\a.png'])
  })
  it('refuses missing files, valueless and unknown flags', () => {
    expect(() => parseUploadArgs(['t'])).toThrow(/Usage/)
    expect(() => parseUploadArgs(['t', 'a.png', '--caption'])).toThrow(/needs a value/)
    expect(() => parseUploadArgs(['t', 'a.png', '--agent', '--caption', 'x'])).toThrow(/needs a value/)
    expect(() => parseUploadArgs(['t', 'a.png', '--bogus'])).toThrow(/Unknown flag --bogus/)
  })
})

describe('attachmentClientRequestId (ADEV-559)', () => {
  const bytes = new Uint8Array([1, 2, 3])
  it('is stable for the same bytes', () => {
    expect(attachmentClientRequestId(bytes)).toBe(attachmentClientRequestId(new Uint8Array([1, 2, 3])))
  })
  it('differs by content', () => {
    expect(attachmentClientRequestId(bytes)).not.toBe(attachmentClientRequestId(new Uint8Array([9])))
  })
})

describe('attachmentClientRequestId fits the server comment key for a full task uuid (ADEV-613)', () => {
  it('survives the derived task-attachment key and parseClientRequestId', () => {
    const uuid = '6fd2140c-fc5f-441e-a6fa-d46a7c5fc5b8'
    const key = taskAttachmentCommentKey(uuid, attachmentClientRequestId(new Uint8Array([1, 2, 3])))
    expect(parseClientRequestId(key)).toEqual({ ok: true, clientRequestId: key })
  })
})

describe('imageMimeTypeFor', () => {
  it('maps image extensions and refuses the rest', () => {
    expect(imageMimeTypeFor('A.PNG')).toBe('image/png')
    expect(imageMimeTypeFor('x.jpg')).toBe('image/jpeg')
    expect(imageMimeTypeFor('x.svg')).toBeNull()
  })
})
