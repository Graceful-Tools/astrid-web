/** ADEV-559: scripts/upload-task-attachment.ts argument handling and idempotency key. */
import { describe, expect, it } from 'vitest'
import { attachmentClientRequestId, imageMimeTypeFor, parseUploadArgs } from '../../scripts/lib/upload-attachment-args'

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
  it('is stable for the same task and bytes', () => {
    expect(attachmentClientRequestId('t', bytes)).toBe(attachmentClientRequestId('t', new Uint8Array([1, 2, 3])))
  })
  it('differs by task and by content, and fits the 200 character limit', () => {
    expect(attachmentClientRequestId('t', bytes)).not.toBe(attachmentClientRequestId('u', bytes))
    expect(attachmentClientRequestId('t', bytes)).not.toBe(attachmentClientRequestId('t', new Uint8Array([9])))
    expect(attachmentClientRequestId('t'.repeat(100), bytes).length).toBeLessThanOrEqual(200)
  })
})

describe('imageMimeTypeFor', () => {
  it('maps image extensions and refuses the rest', () => {
    expect(imageMimeTypeFor('A.PNG')).toBe('image/png')
    expect(imageMimeTypeFor('x.jpg')).toBe('image/jpeg')
    expect(imageMimeTypeFor('x.svg')).toBeNull()
  })
})
