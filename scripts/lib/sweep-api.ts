/**
 * The board writes the release and deploy scripts make, kept small and loud.
 *
 * Every mutation is a single-field `statusRole` PUT (never `listIds` — a
 * full-membership PUT is the strand-a-task bug `scripts/set-task-status.ts`
 * exists to prevent) plus one explanatory comment. `--dry-run` prints what would
 * move and writes nothing.
 *
 * Extracted from scripts/ready-tasks.ts for AWTD-970: that script calls `main()`
 * at import, so nothing inside it could be asserted without firing a network
 * request — which is how a comment writer that signed every sweep notice as the
 * OAuth client's owner went unnoticed. Same reason lib/ready-queue-scope.ts
 * exists.
 */

import { agentMayComplete, blockedTasksToWake, type BlockedTaskRef } from './land-and-deploy'
import type { CommentCache } from './comment-cache'
import { scriptApiOrigin } from './script-client'

/**
 * Author id for the comments these writes sign; see scripts/lib/agent-author.ts.
 * (The client-side Ready/Waiting sweep this was extracted from is gone: the server
 * settles Waiting now, per astrid-core's waiting rules.)
 */
export type SweepAuthorId = string | null

export class SweepApi {
  constructor(
    private readonly auth: Record<string, string>,
    private readonly dryRun: boolean,
    private readonly report: (...args: unknown[]) => void,
    /**
     * Who signs the sweep's writes: comments, status changes and completions.
     * Null means "sign as the authenticated caller" — the field is then
     * OMITTED rather than sent as null, because the API rejects an id it cannot
     * resolve and a sweep that 400s instead of commenting is worse than one
     * wrong byline.
     */
    private readonly authorId: SweepAuthorId = null,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly apiBase: string = scriptApiOrigin(),
    /** Comments already read (ADEV-1425), reused for a task whose `commentStamp` has not changed. */
    private readonly commentCache: CommentCache | null = null,
  ) {}

  /**
   * The body with the agent's signature, on EVERY write (AWTD-1620). The v1 PUT
   * names the actor on the activity line exactly as the comments route does, so
   * a completion sent without it read "Jon Paris marked this as complete" right
   * under a comment correctly signed Claude Agent.
   */
  private signed(body: Record<string, unknown>): string {
    return JSON.stringify({ ...body, ...(this.authorId ? { aiAgentId: this.authorId } : {}) })
  }

  async setStatus(task: { id: string }, statusRole: string): Promise<void> {
    if (this.dryRun) return
    const response = await this.fetchImpl(`${this.apiBase}/api/v1/tasks/${task.id}`, {
      method: "PUT",
      headers: { ...this.auth, "Content-Type": "application/json" },
      body: this.signed({ statusRole }),
    })
    if (!response.ok) {
      this.report(`  ⚠️ could not set ${task.id} → ${statusRole}: HTTP ${response.status}`)
    }
  }

  /** Mark a task complete. Returns whether the server accepted it. */
  async complete(task: { id: string }): Promise<boolean> {
    if (this.dryRun) return true
    const response = await this.fetchImpl(`${this.apiBase}/api/v1/tasks/${task.id}`, {
      method: "PUT",
      headers: { ...this.auth, "Content-Type": "application/json" },
      body: this.signed({ completed: true }),
    })
    if (!response.ok) {
      this.report(`  ⚠️ could not complete ${task.id}: HTTP ${response.status}`)
    }
    return response.ok
  }

  /** The task as the API reports it (`repeating`, `closedReason`, `blocks`), or null when unreadable. */
  async detail(task: { id: string }): Promise<{
    repeating?: string | null
    closedReason?: string | null
    statusRole?: string | null
    blocks?: BlockedTaskRef[]
  } | null> {
    const response = await this.fetchImpl(`${this.apiBase}/api/v1/tasks/${task.id}`, { headers: this.auth })
    if (!response.ok) return null
    const body = await response.json()
    return body.task ?? body
  }

  /** Remove `blockingId` as a blocker of `blockedId`; the server wakes the task when it was the last (ADEV-783). */
  async removeBlocker(blockedId: string, blockingId: string): Promise<boolean> {
    if (this.dryRun) return true
    const response = await this.fetchImpl(`${this.apiBase}/api/v1/tasks/${blockedId}/blockers/${blockingId}`, {
      method: "DELETE",
      headers: this.auth,
    })
    if (!response.ok) {
      this.report(`  ⚠️ could not remove ${blockingId} as a blocker of ${blockedId}: HTTP ${response.status}`)
    }
    return response.ok
  }

  /**
   * ADEV-783: work on `main` moves to Testing, and the tasks waiting on it wake. A repeating or
   * closed-as-not-done task is the exception and is completed. Returns what happened.
   */
  async moveToTesting(task: { id: string; statusRole?: string | null }): Promise<'testing' | 'completed' | 'unchanged'> {
    const detail = await this.detail(task)
    if (detail && agentMayComplete(detail)) {
      return (await this.complete(task)) ? 'completed' : 'unchanged'
    }
    if ((task.statusRole ?? detail?.statusRole ?? '').trim().toLowerCase() !== 'testing') await this.setStatus(task, 'testing')
    for (const blockedId of blockedTasksToWake(detail ?? {})) {
      await this.removeBlocker(blockedId, task.id)
    }
    return 'testing'
  }

  /** Post an approval card (AWTD-1694). One card per action and commit: a repeat answers 200, not 201. */
  async requestApproval(
    task: { id: string },
    approval: { action: 'deploy' | 'migrate'; sha: string; summary: string },
  ): Promise<boolean> {
    if (this.dryRun) return true
    const response = await this.fetchImpl(`${this.apiBase}/api/v1/tasks/${task.id}/approvals`, {
      method: "POST",
      headers: { ...this.auth, "Content-Type": "application/json" },
      body: this.signed(approval),
    })
    if (!response.ok) {
      this.report(`  ⚠️ could not post an approval card on ${task.id}: HTTP ${response.status}`)
    }
    return response.ok
  }

  /** Hand the task to a person, in the lane given, in one write (ADEV-1362). */
  async handOver(task: { id: string }, to: { assigneeId: string; statusRole: string }): Promise<boolean> {
    if (this.dryRun) return true
    const response = await this.fetchImpl(`${this.apiBase}/api/v1/tasks/${task.id}`, {
      method: "PUT",
      headers: { ...this.auth, "Content-Type": "application/json" },
      body: this.signed({ assigneeId: to.assigneeId, statusRole: to.statusRole }),
    })
    if (!response.ok) {
      this.report(`  ⚠️ could not hand over ${task.id}: HTTP ${response.status}`)
    }
    return response.ok
  }

  /** Returns whether the server accepted the comment. */
  async comment(task: { id: string }, content: string): Promise<boolean> {
    if (this.dryRun) return true
    const response = await this.fetchImpl(`${this.apiBase}/api/v1/tasks/${task.id}/comments`, {
      method: "POST",
      headers: { ...this.auth, "Content-Type": "application/json" },
      body: this.signed({ content }),
    })
    if (!response.ok) {
      this.report(`  ⚠️ could not comment on ${task.id}: HTTP ${response.status}`)
    }
    return response.ok
  }

  /** Empty when they cannot be read. A task without a `commentStamp` is always read live. */
  async comments(task: { id: string; commentStamp?: string | null }): Promise<Array<{
    content?: string | null
    systemEventType?: string | null
    createdAt?: string | null
    updatedAt?: string | null
  }>> {
    const load = async () => {
      const response = await this.fetchImpl(`${this.apiBase}/api/v1/tasks/${task.id}/comments`, { headers: this.auth })
      if (!response.ok) return null
      const body = await response.json()
      return Array.isArray(body.comments) ? body.comments : []
    }
    return (await (this.commentCache ? this.commentCache.read(task, load) : load())) ?? []
  }
}
