/**
 * ADEV-1362: finished work whose PR the ship bot holds for good, where waiting clears nothing.
 *
 * On 2026-12-27 two finished tasks sat in Doing for hours: one PR was a draft, the other's branch was
 * `fix/adev-1346-…`. A third stall had not happened yet: a core `.github/` PR waits for an
 * `agent-security-review` check that repo never runs. The ship log gave the reason on every tick and
 * nothing moved the task. Each decision here acts once: what it does (ready the PR, a comment that
 * supersedes the handoff, a merge card with the task handed over) is what makes the next tick return null.
 */

import {
  AGENT_BRANCH,
  MERGE_APPROVAL_REQUEST,
  branchMailbox,
  changesWorkflowFiles,
  mergeApprovalRequestComment,
  mergeCardForHead,
  mergeCardHandover,
  type CloudHandoffComment,
  type CloudHandoffTask,
} from './cloud-handoff'
import { landableCorePullRequests, type CorePullRequest, type MergeHandoffHolder } from './core-handoff'
import {
  SECURITY_REVIEW_CHECK,
  carriesTaskId,
  landablePullRequests,
  protectedPathHold,
  sensitivePaths,
  type PullRequestSummary,
} from './land-and-deploy'
import { markerOfAnotherPr, type PullRequestHead } from './marker-landing'
import type { RemoteContains } from './remote-history'
import { markedShaIn, stuckHandoffKind } from './stuck-handoff'

type Gh = (args: string[]) => string

const firstLine = (error: unknown) => (error instanceof Error ? error.message : String(error)).split('\n')[0]

export type DraftOutcome =
  /** The PR is no longer a draft; its merge state must be read again. */
  | { state: 'ready' }
  /** GitHub refused: `reason` goes to the agent with the task. */
  | { state: 'refused'; reason: string }
  /** Left as it is: a person made it a draft, or that could not be read. */
  | { state: 'held'; why: string }

/**
 * A draft whose handoff is live is finished work somebody opened with `--draft`; cloud runs may not
 * run `gh pr ready`, so the ship job does. A person who turned the PR back into a draft meant "not
 * yet", and that stays. Null when there is nothing to settle.
 */
export function settleDraft(input: {
  pr: { number: number; isDraft?: boolean; cloudHandoffValid?: boolean; handoffCurrent?: boolean }
  gh: Gh
  /** Omitted: the checkout's own repo. */
  repo?: string
}): DraftOutcome | null {
  const { pr, gh, repo } = input
  if (!pr.isDraft || pr.cloudHandoffValid !== true || pr.handoffCurrent !== true) return null
  let last: string | undefined
  try {
    last = gh(['api', '--paginate', `repos/${repo ?? '{owner}/{repo}'}/issues/${pr.number}/timeline?per_page=100`, '--jq',
      '.[] | select(.event == "convert_to_draft" or .event == "ready_for_review") | "\\(.event) \\(.actor.type)"'])
      .trim().split('\n').pop()
  } catch (error) {
    return { state: 'held', why: `could not read who made it a draft (${firstLine(error)})` }
  }
  if (last === 'convert_to_draft User') return { state: 'held', why: 'a person turned it back into a draft' }
  const ready = () => gh(['pr', 'ready', String(pr.number), ...(repo ? ['--repo', repo] : [])])
  try {
    ready()
  } catch {
    // A round trip through the agent costs a whole run, so one network failure does not cause it.
    try {
      ready()
    } catch (error) {
      return { state: 'refused', reason: `it is a draft and the ship job could not mark it ready (${firstLine(error)})` }
    }
  }
  return { state: 'ready' }
}

/**
 * The board task to send back because the PR's branch does not carry its key (ADEV-1131, and any
 * branch name since ADEV-1362), or null. Only a CURRENT handoff: the send-back comment ends it, so
 * the task is told once.
 */
export function stuckHolderFor(input: {
  repo: string
  number: number
  why: string | null | undefined
  holders: MergeHandoffHolder[]
}): (MergeHandoffHolder & { id: string }) | null {
  if (stuckHandoffKind(input.why) !== 'branch-key') return null
  const holder = input.holders.find(h =>
    h.current && h.id && h.repo.toLowerCase() === input.repo.toLowerCase() && h.number === input.number)
  return holder?.id ? { ...holder, id: holder.id } : null
}

/**
 * ADEV-1481: astrid-core and the sibling repos, the web rule of `sendBackForRework`: a live handoff
 * whose marker names a commit that is not the PR's head goes back to its agent. `sendBack` is the
 * reason, or null with `why` when there is something to say in the log.
 *
 * Left alone: a superseded marker, a draft, and a marker another PR of the task answers for
 * (ADEV-1273). Merged PRs are not asked about: AWAITING-MERGE names its PR, and web skips those only
 * because its unlanded report covers them, which core does not have. A head that only merged main is
 * an eligible handoff and has no hold reason (ADEV-1482). Unreadable history holds the PR until the
 * next tick.
 */
export function staleCoreHandoff(input: {
  pr: CorePullRequest
  why: string | null | undefined
  /** `isAwaitingMerge`: no release, rework or redo claim since the marker. */
  current: boolean
  identifier?: string | null
  openPrs: PullRequestHead[]
  contains: RemoteContains
  /** `siblingMainMerge`'s: it could not tell whether the head only merged main. */
  mainMergeUnknown: (marked: string, head: string) => boolean
}): { sendBack: string | null; why?: string } {
  const { pr, why, current, identifier, openPrs, contains, mainMergeUnknown } = input
  const marked = markedShaIn(why)
  if (!why || !marked || stuckHandoffKind(why) !== 'marker-mismatch' || !current || pr.isDraft || !pr.headRefOid) return { sendBack: null }
  const name = marked.slice(0, 8)
  if (mainMergeUnknown(marked, pr.headRefOid)) {
    return { sendBack: null, why: `could not check whether the head is ${name} plus merges of main — left for the next tick` }
  }
  try {
    if (markerOfAnotherPr({ marked, identifier, number: pr.number, headSha: pr.headRefOid, openPrs, mergedPrs: [], contains })) {
      return { sendBack: null, why: `${name} is not this PR's handoff — its task is not sent back over it` }
    }
  } catch (error) {
    return { sendBack: null, why: `could not compare ${name} with the head (${firstLine(error)}) — left for the next tick` }
  }
  return { sendBack: why }
}

/**
 * Web: the open PR at a handed-off head whose branch name nothing can land. The ship bot takes
 * `agent/<agent>/<KEY>-…`, and the Mac's landing sweep takes a hand-opened `…awtd-<n>…`
 * (carriesTaskId). GitHub's own Copilot agent names its branches itself. Null when any PR at that
 * head can land, which is how it looks once the agent has pushed the commit under a proper name.
 *
 * ADEV-1705: an agent branch lands only for the task it names, so one naming another task is refused
 * for `holder`. #1791 sat green for 4 hours on a branch named after the report its task came from.
 */
export function refusedBranchPr<T extends PullRequestHead>(sha: string, openPrs: T[], holder?: {
  /** The task whose handoff names `sha`. */
  identifier: string
  /** Other tasks with a live handoff at `sha`: a PR on one of their branches lands through that task. */
  landsFor?: string[]
}): T | null {
  const atHead = openPrs.filter(pr => pr.headRefOid?.startsWith(sha.toLowerCase()))
  const landsFor = holder && [holder.identifier, ...(holder.landsFor ?? [])].map(id => id.toUpperCase())
  const refused = (branch: string) => {
    if (branch.startsWith('copilot/')) return false
    const [, agent, named] = AGENT_BRANCH.exec(branch) ?? []
    if (!agent) return !carriesTaskId(branch)
    return !branchMailbox(agent) || (landsFor !== undefined && !landsFor.includes(named.toUpperCase()))
  }
  return atHead.length && atHead.every(pr => refused(pr.headRefName)) ? atHead[0] : null
}

/** Why `refusedBranchPr`'s PR cannot land, in the words `stuckHandoffKind` reads. */
export function refusedBranchReason(branch: string, identifier: string): string {
  return `the ship bot does not take the branch name ${branch}, the handoff is on ${identifier}: ` +
    `an agent branch is agent/<agent>/${identifier}-…`
}

/** What the ship bot owes the board's owner: the card to post (null when it is up) and the handover. */
export interface MergeCardDue {
  comment: string | null
  handover: ReturnType<typeof mergeCardHandover>
}

/**
 * A core or sibling-repo PR that everything but a person has cleared: post the merge card and hand
 * the task to the board's owner. "Everything but a person" is asked of the landing rule itself: held
 * now, landed if the owner had approved. `comment` is null when the card is already there and only
 * the handover is owed. Null when there is nothing to ask.
 */
export function mergeCardDue(input: {
  repo: string
  pr: CorePullRequest
  /** `isAwaitingMerge`: no release, rework or redo claim since the marker. */
  current: boolean
  task: CloudHandoffTask
  comments: CloudHandoffComment[]
  /** Whether the ship job's lander token may merge workflow files in this repo. */
  canMergeWorkflows: boolean
}): MergeCardDue | null {
  const { repo, pr } = input
  return cardDue({
    ...input,
    lands: candidate => landableCorePullRequests([candidate], { canMergeWorkflows: true }).land.length > 0,
    link: `[${repo}#${pr.number}](https://github.com/${repo}/pull/${pr.number})`,
    hold: () => {
      const paths = sensitivePaths(pr.files)
      return protectedPathHold(pr.files, pr.patches) ??
        `changes ${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ', …' : ''}, and ${repo} runs no ${SECURITY_REVIEW_CHECK} to vouch for it`
    },
  })
}

/**
 * ADEV-1399: the same for a web PR. The bot writes the card itself only when the security review
 * passed the change and rated it high risk; a review that failed it goes back to the agent
 * (`reworkReason`). Where the agent already posted a card, for any hold, only the handover is owed.
 * A `.github/` change with no card is the landing sweep's to read first (ADEV-325).
 */
export function webMergeCardDue(input: {
  pr: PullRequestSummary
  task: CloudHandoffTask
  comments: CloudHandoffComment[]
  canMergeWorkflows: boolean
}): MergeCardDue | null {
  const { pr } = input
  if (!pr.reviewRatedHighRisk && !pr.mergeCardForHead) return null
  return cardDue({
    ...input,
    current: pr.handoffCurrent === true,
    lands: candidate => landablePullRequests([candidate], { canMergeWorkflows: true }).land.length > 0,
    link: pr.url ? `[PR #${pr.number}](${pr.url})` : `PR #${pr.number}`,
    hold: () => `the ${SECURITY_REVIEW_CHECK} check passed the change but rated it high risk. Its findings are in a comment on the PR`,
  })
}

/** The shared decision. The repos differ only in their landing rule and in how the hold is worded. */
function cardDue<T extends PullRequestSummary>(input: {
  pr: T
  current: boolean
  task: CloudHandoffTask
  comments: CloudHandoffComment[]
  canMergeWorkflows: boolean
  /** The repo's own landing rule. */
  lands: (pr: T) => boolean
  link: string
  hold: () => string
}): MergeCardDue | null {
  const { task, comments, current, canMergeWorkflows } = input
  const headSha = input.pr.headRefOid
  if (input.pr.cloudHandoffValid !== true || !current || input.pr.personApproved || !headSha) return null

  const unmergeable = !canMergeWorkflows && changesWorkflowFiles(input.pr.files).length > 0
  // GitHub answers BLOCKED to a token that may not merge workflow files; the checks still count.
  const pr = unmergeable && input.pr.mergeStateStatus === 'BLOCKED' ? { ...input.pr, mergeStateStatus: 'CLEAN' } : input.pr
  if (input.lands({ ...pr, personApproved: false }) || !input.lands({ ...pr, personApproved: true })) return null

  const handover = mergeCardHandover(task)
  if (mergeCardForHead({ prNumber: pr.number, headSha, task, comments })) {
    return handover && !answered(comments, pr.number, headSha) ? { comment: null, handover } : null
  }
  const why = [
    `${input.link} is finished, and nothing else holds it, but it needs a person: ${input.hold()}.`,
    unmergeable
      ? `The ship bot cannot merge workflow files in this run, so if it stays open after your answer, merge it on GitHub.`
      : 'Option 1 lets the ship bot merge it at this commit.',
  ].join(' ')
  return { comment: mergeApprovalRequestComment({ prNumber: pr.number, headSha, why }), handover }
}

/** Has a person commented since the newest card for this head? Then the task's place is their choice. */
function answered(comments: CloudHandoffComment[], prNumber: number, headSha: string): boolean {
  const at = (comment: CloudHandoffComment) => new Date(comment.createdAt ?? 0).getTime()
  const card = Math.max(0, ...comments
    .filter(comment => (comment.content ?? '').includes(`${MERGE_APPROVAL_REQUEST} #${prNumber} ${headSha}`)).map(at))
  return comments.some(comment => at(comment) > card && Boolean(comment.authorId) && comment.author?.isAIAgent === false)
}
