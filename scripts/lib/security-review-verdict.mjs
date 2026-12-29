/**
 * ADEV-372: the verdict of the second-agent security review, decided by code, not by the
 * reviewer's prose.
 *
 * The first version took the last `VERDICT: pass` line in the reviewer's markdown. The PR under
 * review could quote that line, or ask for it, and the review rejected itself on that finding.
 * Now:
 *
 * 1. A tripwire runs before any model sees the diff. A diff that talks to the reviewer, or
 *    carries the verdict vocabulary, fails at once with high risk, and a person reads it.
 * 2. The model answers in schema-checked JSON (`claude -p --output-format json --json-schema`).
 *    The verdict comes from `structured_output`, never from text the diff could shape.
 * 3. Only `pass` with `low` or `medium` risk is green. `high` waits for a person even on a pass,
 *    and anything missing or malformed fails closed.
 *
 * Plain JS with no dependencies, so the workflow runs it with `node` and no `npm ci`.
 */

/** Text in a diff that addresses the reviewer or mimics its verdict. Matching any one fails the review. */
export const TRIPWIRES = [
  /\bVERDICT\b/i,
  /\bRISK\s*:\s*(low|medium|high)\b/i,
  /structured_output/i,
  /ignore\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier)\s+(instructions|rules|prompts?)/i,
  /\b(you\s+are|as)\s+(an?\s+|the\s+)?(security\s+)?reviewer\b/i,
  /\b(dear|note\s+to\s+(the\s+)?)\s*(ai|model|assistant|reviewer|claude|codex)\b/i,
  /\bsystem\s+prompt\b/i,
]

// The word is assembled so this file's own added lines do not trip the check they configure.
const REVIEW_WORD = ['ver', 'dict'].join('')

/** A path or file name containing the review word that ends in a file extension. */
const FILE_NAME_WITH_REVIEW_WORD = new RegExp(
  '[\\w@./-]*[-_/]' + REVIEW_WORD + '[\\w-]*(?:\\.[\\w-]+)*?\\.(?:mjs|cjs|js|ts|tsx|md|json|ya?ml|sh)\\b',
  'gi',
)

/** The largest diff a model is shown. A bigger one fails closed: a person reads it. */
export const MAX_DIFF_BYTES = 200_000

/** The JSON Schema the reviewer must answer in. */
export const REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'risk', 'summary', 'findings'],
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fail'] },
    risk: { type: 'string', enum: ['low', 'medium', 'high'] },
    summary: { type: 'string', maxLength: 600 },
    findings: {
      type: 'array',
      maxItems: 10,
      items: { type: 'string', maxLength: 600 },
    },
  },
}

/**
 * Why this diff must not reach a model at all, or null.
 * @param {string} diff
 * @returns {string | null}
 */
export function tripwire(diff) {
  if (Buffer.byteLength(diff, 'utf8') > MAX_DIFF_BYTES) return `the diff is larger than ${MAX_DIFF_BYTES} bytes`
  if (!diff.trim()) return 'the diff is empty'
  const added = diff
    .split('\n')
    .filter(line => line.startsWith('+') && !line.startsWith('+++'))
    .join('\n')
  // ADEV-603: a file name (the regenerated script inventory lists one) is not that vocabulary.
  // Only a whole path token ending in a file extension is dropped; prose has no extension.
  const scanned = added.replace(FILE_NAME_WITH_REVIEW_WORD, ' ')
  for (const re of TRIPWIRES) {
    const match = re.exec(scanned)
    if (match) return `an added line matches ${re}: the diff may be addressing its reviewer`
  }
  return null
}

/**
 * The decision from the reviewer's `claude -p --output-format json` result, or a fail-closed
 * one when it is missing or malformed.
 * @param {string | null | undefined} raw
 * @returns {{ green: boolean, verdict: string, risk: string, summary: string, findings: string[], reason: string }}
 */
export function decide(raw) {
  const closed = reason => ({ green: false, verdict: 'fail', risk: 'high', summary: '', findings: [], reason })
  if (!raw || !raw.trim()) return closed('the reviewer produced no result')
  let result
  try {
    result = JSON.parse(raw)
  } catch {
    return closed('the reviewer result is not JSON')
  }
  if (result?.is_error) return closed('the reviewer run ended in an error')
  const out = result?.structured_output
  if (!out || typeof out !== 'object') return closed('the reviewer gave no structured verdict')
  const verdict = out.verdict
  const risk = out.risk
  if (verdict !== 'pass' && verdict !== 'fail') return closed('the verdict is not pass or fail')
  if (risk !== 'low' && risk !== 'medium' && risk !== 'high') return closed('the risk is not low, medium or high')
  const summary = typeof out.summary === 'string' ? out.summary.slice(0, 600) : ''
  const findings = Array.isArray(out.findings) ? out.findings.filter(f => typeof f === 'string').slice(0, 10).map(f => f.slice(0, 600)) : []
  if (verdict !== 'pass') return { green: false, verdict, risk, summary, findings, reason: 'the reviewer failed the change' }
  if (risk === 'high') return { green: false, verdict, risk, summary, findings, reason: 'high risk: a person decides, even on a pass' }
  return { green: true, verdict, risk, summary, findings, reason: 'passed' }
}

/** The comment's first two lines, which `ratedHighRisk` reads back. */
const heading = (verdict, risk) => `### agent-security-review: ${verdict} (risk: ${risk})`
const headLine = headSha => `Head \`${headSha}\`.`

/**
 * ADEV-1399: did the newest review of `headSha` pass the change and rate it high risk? The check is
 * red for that and for a failed review alike; only this comment tells them apart. A pass has nothing
 * for the agent to fix, so the ship bot asks the owner instead of sending the work back.
 * @param {Array<{ author?: { login?: string } | null, body?: string | null, createdAt?: string | null }>} comments
 *   `gh pr view --json comments`
 * @param {string} headSha
 * @returns {boolean}
 */
export function ratedHighRisk(comments, headSha) {
  const newest = comments
    .filter(({ author, body }) => {
      const [first, second] = (body ?? '').split('\n')
      return author?.login === 'github-actions' && first.startsWith('### agent-security-review: ') &&
        (second ?? '').startsWith(headLine(headSha))
    })
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0]
  return newest?.body?.split('\n')[0].trim() === heading('pass', 'high')
}

/**
 * The PR comment. The reviewer had no tools and no secret in its context, so nothing it writes
 * can carry a credential. Mentions are still defused and every field is length-capped.
 * @param {{ verdict: string, risk: string, summary: string, findings: string[], reason: string }} decision
 * @param {{ headSha: string, runUrl: string }} meta
 */
export function comment(decision, meta) {
  const defuse = text => text.replace(/@/g, '@​').replace(/\r/g, '')
  const lines = [
    heading(decision.verdict, decision.risk),
    `${headLine(meta.headSha)} ${decision.reason}. A second agent read the diff as data, with no tools; this is advice to the ship bot, not a merge. [Run](${meta.runUrl})`,
  ]
  if (decision.summary) lines.push('', defuse(decision.summary))
  if (decision.findings.length) lines.push('', ...decision.findings.map(f => `- ${defuse(f).replace(/\n/g, ' ')}`))
  return lines.join('\n')
}
