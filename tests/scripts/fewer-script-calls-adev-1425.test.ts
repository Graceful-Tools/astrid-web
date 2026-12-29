/**
 * ADEV-1425: our own scripts were 94% of all comment reads and most logins. A task's comments are
 * read again only when its `commentStamp` changed, one process logs in once, and each script names
 * itself instead of calling itself `node`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { CommentCache, jobCommentCacheFile } from '../../scripts/lib/comment-cache'
import { SweepApi } from '../../scripts/lib/sweep-api'
import { boardTasksUrl } from '../../scripts/lib/board-read-url'
import { readCommentsOnce } from '../../scripts/lib/claim-next'
import { namedFetch, scriptUserAgent } from '../../scripts/lib/script-user-agent'

const API = 'https://tasks.test'
const reply = (comments: unknown[]) => new Response(JSON.stringify({ comments }), { status: 200 })
const reader = (fetchImpl: typeof fetch, cache: CommentCache | null) =>
  new SweepApi({ 'X-OAuth-Token': 't' }, false, () => {}, null, fetchImpl, API, cache)

describe('ADEV-1425: comments are read again only when the stamp changed', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'comment-cache-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('ADEV-1425: reuses comments across sweeps while the stamp stands, then reads the new one', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(reply([{ content: 'one' }]))
      .mockResolvedValueOnce(reply([{ content: 'one' }, { content: 'two' }]))
    const cache = new CommentCache()

    // Two readers, as moveLandedToTesting and completeDeployedTasks each build their own.
    await reader(fetchImpl, cache).comments({ id: 'a', commentStamp: '1:10' })
    expect(await reader(fetchImpl, cache).comments({ id: 'a', commentStamp: '1:10' })).toHaveLength(1)
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    expect(await reader(fetchImpl, cache).comments({ id: 'a', commentStamp: '2:20' })).toHaveLength(2)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('ADEV-1425: a task with no stamp is read live every time', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => reply([]))
    const api = reader(fetchImpl, new CommentCache())
    await api.comments({ id: 'a' })
    await api.comments({ id: 'a' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('ADEV-1425: a failed read is not remembered as "no comments"', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 500 }))
      .mockResolvedValueOnce(reply([{ content: 'one' }]))
    const api = reader(fetchImpl, new CommentCache())
    expect(await api.comments({ id: 'a', commentStamp: '1:10' })).toEqual([])
    expect(await api.comments({ id: 'a', commentStamp: '1:10' })).toHaveLength(1)
  })

  it('ADEV-1425: the next pass of the job starts from what this one read, dropping tasks that left', async () => {
    const file = join(dir, 'cache.json')
    const first = new CommentCache(file)
    await first.read({ id: 'a', commentStamp: '1:10' }, async () => ['a'])
    await first.read({ id: 'gone', commentStamp: '1:10' }, async () => ['gone'])
    first.save()

    const second = new CommentCache(file)
    const load = vi.fn(async () => ['fresh'])
    expect(await second.read({ id: 'a', commentStamp: '1:10' }, load)).toEqual(['a'])
    expect(load).not.toHaveBeenCalled()
    second.save()

    const third = new CommentCache(file)
    expect(await third.read({ id: 'a', commentStamp: '1:10' }, load)).toEqual(['a'])
    expect(await third.read({ id: 'gone', commentStamp: '1:10' }, load)).toEqual(['fresh'])
  })

  it('ADEV-1425: a damaged file is an empty cache', async () => {
    const file = join(dir, 'cache.json')
    writeFileSync(file, '{ not json')
    expect(await new CommentCache(file).read({ id: 'a', commentStamp: '1:1' }, async () => ['live'])).toEqual(['live'])
  })

  it('ADEV-1425: is kept on disk only in a CI job', () => {
    expect(jobCommentCacheFile({ RUNNER_TEMP: '/tmp/r' })).toBeNull()
    expect(jobCommentCacheFile({ GITHUB_ACTIONS: 'true', RUNNER_TEMP: '/tmp/r' })).toBe('/tmp/r/astrid-comment-cache.json')
  })

  it('ADEV-1425: only a reader that asks gets stamps', () => {
    expect(new URL(boardTasksUrl({ boardId: 'b', limit: 5, commentStamps: true })).searchParams.get('include')).toBe('commentStamp')
    expect(new URL(boardTasksUrl({ boardId: 'b', limit: 5 })).searchParams.has('include')).toBe(false)
  })
})

describe('ADEV-1425: the claim walk', () => {
  it('ADEV-1425: reads a task once for all its rules, and retries a failed read', async () => {
    const read = vi.fn(async (task: { id: string }) => {
      if (task.id === 'bad' && read.mock.calls.length === 1) throw new Error('HTTP 500')
      return [{ content: task.id }]
    })
    const comments = readCommentsOnce(read)
    await expect(comments({ id: 'bad' })).rejects.toThrow('HTTP 500')
    await expect(comments({ id: 'bad' })).resolves.toHaveLength(1)
    await Promise.all([comments({ id: 'a' }), comments({ id: 'a' })])
    expect(read).toHaveBeenCalledTimes(3)
  })
})

describe('ADEV-1425: a script names itself', () => {
  const origins = new Set([API])
  const agentOf = (fetchImpl: ReturnType<typeof vi.fn<typeof fetch>>) =>
    new Headers(fetchImpl.mock.calls[0][1]?.headers).get('user-agent')

  it('ADEV-1425: by file name only, never its path', () => {
    expect(scriptUserAgent('/Users/someone/code/scripts/land-and-deploy.ts')).toBe('astrid-script/land-and-deploy')
    expect(scriptUserAgent('')).toBe('astrid-script/unknown')
  })

  it('ADEV-1425: to the API, keeping the other headers', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response())
    await namedFetch(fetchImpl, 'astrid-script/x', origins)(`${API}/api/v1/tasks`, { method: 'POST', headers: { 'X-OAuth-Token': 't' } })
    expect(agentOf(fetchImpl)).toBe('astrid-script/x')
    expect(new Headers(fetchImpl.mock.calls[0][1]?.headers).get('x-oauth-token')).toBe('t')
    expect(fetchImpl.mock.calls[0][1]?.method).toBe('POST')
  })

  it('ADEV-1425: not over a name already given, and not to anyone else', async () => {
    const named = vi.fn<typeof fetch>(async () => new Response())
    await namedFetch(named, 'astrid-script/x', origins)(API, { headers: { 'User-Agent': 'astrid-agent/1' } })
    expect(agentOf(named)).toBe('astrid-agent/1')

    const other = vi.fn<typeof fetch>(async () => new Response())
    await namedFetch(other, 'astrid-script/x', origins)('https://elsewhere.test/hook', {})
    expect(agentOf(other)).toBeNull()
  })
})
