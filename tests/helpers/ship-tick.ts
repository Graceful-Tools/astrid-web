/**
 * One tick of the real `scripts/land-and-deploy.ts`, against a GitHub, a git and an Astrid board
 * that exist only here (ADEV-1473).
 *
 * The rules in scripts/lib are pure and have their own tests. What had none is the script that
 * gathers the facts those rules read, and it gathers them separately for astrid-web and for the
 * sibling repositories. So this imports the script itself and replaces only its two ways out:
 * `execFileSync` and `fetch`. A command or a request nobody foresaw fails the test by name, so
 * nothing here can reach a network or need a token.
 */
import { vi } from 'vitest'
import { agentEmail } from '@/lib/brand/agent-emails'

export type ShipPath = 'web' | 'core' | 'android'

export const HEAD = 'a1b2c3d4'.padEnd(40, '0')
/** Another commit: what a stale marker names. */
export const OTHER = 'feedface'.padEnd(40, '0')
/** The head of the second PR in the same tick (`withReadyNeighbour`). */
const NEIGHBOUR_HEAD = 'c0ffee11'.padEnd(40, '0')
const MERGE_COMMIT = 'beefcafe'.padEnd(40, '0')
/** The merges a ship batch tests (ADEV-1502). */
const BATCH_COMMIT = 'ba7c4000'.padEnd(40, '0')

const OWNER = 'owner-1'
const AGENT = 'agent-1'
const BOARD = 'web-board'
const REPOS: Record<ShipPath, string> = {
  web: 'Graceful-Tools/astrid-web',
  core: 'Graceful-Tools/astrid-core',
  android: 'Graceful-Tools/astrid-android',
}
const LANDER = 'lander'

export interface Check {
  name: string
  bucket: string
  workflow?: string
  /** For a cancelled check: how long ago it ended. */
  endedMinutesAgo?: number
}

/** The evidence, said once and served to every path in that path's own shape. */
export interface ShipCase {
  checks?: Check[]
  /** Checks whose latest run on `main` failed. */
  redOnMain?: string[]
  files?: string[]
  /** The changed lines GitHub returns for each `.github/` file. */
  patch?: string
  mergeable?: string
  mergeState?: string
  /** What the lander token is told, when it differs. */
  asLander?: { mergeStateStatus: string; reviewDecision?: string }
  isDraft?: boolean
  /** The PR's branch, when it is not named after the task. `ADEV-3` is a task on another board. */
  branch?: string
  /** The branch the PR merges into. */
  base?: string
  /** The sha in the agent's AWAITING-DEPLOY / AWAITING-MERGE line. Null: no marker at all. */
  marked?: string | null
  /** `git` says the head is the marked commit plus one clean merge of main. */
  headIsMainMergeOfMarked?: boolean
  /** Somebody edited that merge: its tree is not the one git makes of its parents. */
  mergeHasHandEdit?: boolean
  /** The owner tapped "1 — Land it" on the agent's card for this head. */
  ownerApproved?: boolean
  /** GitHub refuses the merge because the head moved after its checks were read. */
  headMovedBeforeMerge?: boolean
  /** The HTTP status of the task read, when it is not 200. */
  taskStatus?: number
  /** The HTTP status of the task's comments read, when it is not 200. */
  commentsStatus?: number
  /** A second PR, #8, is listed after this one and is ready to land. */
  withReadyNeighbour?: boolean
  /** `main` moved after the branch was cut, so its checks did not run on what would land. */
  behindMain?: boolean
  /** Git cannot list the ship batch's branches. */
  batchBranchesUnreadable?: boolean
  /** Pending migrations on the merged main, name to SQL. */
  migrations?: Record<string, string>
}

export interface TickResult {
  exitCode: number
  /** What the tick printed about the PR and its task. */
  said: string[]
  /** What it changed, on GitHub and on the board. Nothing, in a dry run. */
  did: string[]
  /** Lines written to GITHUB_OUTPUT, which make the workflow look again. */
  outputs: string[]
  /** The closing report, which goes to the list chat. */
  report: string
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** gh exits non-zero on a red or pending check, with its JSON still on stdout. */
const failsWith = (message: string, stdout = '') => Object.assign(new Error(message), { stdout })

export async function shipTick(
  path: ShipPath,
  given: ShipCase,
  options: { dryRun?: boolean; lander?: boolean } = {},
): Promise<TickResult> {
  const { dryRun = false, lander = true } = options
  const repo = REPOS[path]
  const number = 7
  const files = given.files ?? ['lib/a.ts']
  const checks = given.checks ?? [{ name: 'unit', bucket: 'pass' }]
  const marked = given.marked === undefined ? HEAD : given.marked
  const did: string[] = []
  const lines: string[] = []
  const outputs: string[] = []
  const unexpected: string[] = []
  const refuse = (what: string): never => {
    unexpected.push(what)
    throw new Error(`unexpected ${what}`)
  }

  const pr = {
    number, title: 'work', body: '', url: `https://github.com/${repo}/pull/${number}`,
    headRefName: given.branch ?? 'agent/claude-code/ADEV-1-work', headRefOid: HEAD, baseRefName: given.base ?? 'main', isCrossRepository: false,
    isDraft: given.isDraft ?? false, state: 'OPEN',
    mergeable: given.mergeable ?? 'MERGEABLE', mergeStateStatus: given.mergeState ?? 'CLEAN',
    files: files.map(name => ({ path: name })), mergeCommit: null as { oid: string } | null,
  }

  const neighbour = {
    ...pr, number: 8, url: `https://github.com/${repo}/pull/8`, headRefName: 'agent/claude-code/ADEV-2-next', headRefOid: NEIGHBOUR_HEAD,
    baseRefName: 'main', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', files: [{ path: 'lib/b.ts' }],
  }
  const prs = given.withReadyNeighbour ? [pr, neighbour] : [pr]

  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()
  const agent = { id: AGENT, email: agentEmail('claude'), isAIAgent: true }
  const markerFor = (n: number, sha: string) => path === 'web' ? `AWAITING-DEPLOY: ${sha}` : `AWAITING-MERGE: ${repo}#${n} ${sha}`
  const comments: Array<Record<string, unknown>> = [
    { content: marked ? `Done.\n${markerFor(number, marked)}` : 'Done.', createdAt: at(60), authorId: AGENT, author: agent },
  ]
  if (given.ownerApproved) {
    comments.push(
      { content: `Land it?\n\nMERGE-APPROVAL-REQUEST: #${number} ${HEAD}`, createdAt: at(50), authorId: AGENT, author: agent },
      { content: '1 — Land it', createdAt: at(40), authorId: OWNER, author: { isAIAgent: false, email: 'owner@example.com' } },
    )
  }
  const task: Record<string, unknown> = {
    id: 'task-1', identifier: 'ADEV-1', completed: false, statusRole: 'doing', repeating: 'never', assignee: agent,
    lists: [{ id: BOARD, ownerId: OWNER }], blocks: [],
  }

  const neighbourTask: Record<string, unknown> = { ...task, id: 'task-2', identifier: 'ADEV-2' }
  const neighbourComments: Array<Record<string, unknown>> = [
    { content: `Done.\n${markerFor(neighbour.number, NEIGHBOUR_HEAD)}`, createdAt: at(60), authorId: AGENT, author: agent },
  ]

  const gh = (args: string[], token: string | undefined): string => {
    const command = args.join(' ')
    const flag = (name: string) => args[args.indexOf(name) + 1]
    // As gh does: only the fields asked for. A fact the script never asks for stays unknown to it.
    const asked = (row: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(row).filter(([key]) => flag('--json').split(',').includes(key)))
    const ours = (args.includes('--repo') ? flag('--repo') : REPOS.web) === repo
    if (command.startsWith('run list') && args.includes('--branch')) return '[]'
    if (command.startsWith('workflow run')) {
      did.push(`started ${args[2]} on ${flag('--ref')}`)
      return ''
    }
    if (command.startsWith('pr list')) {
      return JSON.stringify(ours ? prs.filter(row => (row.state === 'OPEN') === (flag('--state') === 'open')).map(asked) : [])
    }
    if (args[0] === 'pr' && !ours) return refuse(`command: gh ${command}`)
    if (args[0] === 'pr' && args[2] === String(neighbour.number)) {
      if (args[1] === 'checks') return JSON.stringify([{ name: 'unit', bucket: 'pass', workflow: '' }])
      if (args[1] === 'view') return JSON.stringify(asked({ ...neighbour, comments: [] }))
      if (args[1] !== 'merge') return refuse(`command: gh ${command}`)
      did.push('merged the neighbour')
      neighbour.state = 'MERGED'
      neighbour.mergeCommit = { oid: MERGE_COMMIT }
      return ''
    }
    if (command.startsWith('pr checks')) {
      const rows = checks.map(({ endedMinutesAgo, ...check }) => ({
        workflow: '', ...check, ...(command.includes('completedAt') ? { completedAt: at(endedMinutesAgo ?? 60) } : {}),
      }))
      if (rows.every(row => row.bucket === 'pass')) return JSON.stringify(rows)
      throw failsWith('exit 1', JSON.stringify(rows))
    }
    if (command.startsWith('pr view')) {
      return JSON.stringify(asked({ ...pr, comments: [], ...(token === LANDER ? given.asLander : {}) }))
    }
    if (command.startsWith('pr merge')) {
      if (given.headMovedBeforeMerge) throw failsWith('Head branch was modified. Review and try the merge again.')
      did.push(`merged with the ${token} token, pinned to ${flag('--match-head-commit')}`)
      pr.state = 'MERGED'
      pr.mergeCommit = { oid: MERGE_COMMIT }
      return ''
    }
    if (command.startsWith('pr ready')) {
      did.push('marked the PR ready for review')
      pr.isDraft = false
      return ''
    }
    const url = args.find(arg => arg.startsWith('repos/')) ?? ''
    if (url.includes(`/pulls/${number}/files`)) {
      return files.map(name => JSON.stringify({ path: name, status: 'modified', patch: given.patch ?? '+      - run: npm test' })).join('\n')
    }
    if (url.includes('/commits/main/check-runs')) {
      return JSON.stringify((given.redOnMain ?? []).map(name => ({ name, conclusion: 'failure' })))
    }
    // Nobody turned the PR into a draft by hand; the merged branch is tidied away.
    if (url.includes('/timeline') || args.includes('DELETE')) return ''
    // Is a marker's commit astrid-core's? Here it never is.
    if (url.includes('/compare/')) throw failsWith('HTTP 404')
    return refuse(`command: gh ${command}`)
  }

  const git = (args: string[]): string => {
    const command = args.join(' ')
    // `init` and `update-ref` are the temporary copy of a sibling repository (ADEV-1482).
    if (/^(fetch|cat-file|branch -r|init --quiet --bare|update-ref)/.test(command)) return ''
    // The ship batch's branches (ADEV-1502): none yet, and a push of one is something done.
    if (command.startsWith('ls-remote')) {
      if (given.batchBranchesUnreadable) throw failsWith('could not read from remote')
      return ''
    }
    if (command.includes(' commit-tree ')) return BATCH_COMMIT
    if (command.startsWith('push')) {
      did.push(`pushed ${args[args.length - 1].replace(/^.*refs\/heads\//, '')}`)
      return ''
    }
    if (command.startsWith('merge-base --is-ancestor')) {
      const [, , commit, tip] = args
      // Both branches already hold today's main, so their own checks ran on what lands (ADEV-1502).
      if (commit === MERGE_COMMIT && (tip === HEAD || tip === NEIGHBOUR_HEAD) && !given.behindMain) return ''
      if (commit === NEIGHBOUR_HEAD && tip === 'origin/main' && neighbour.state === 'MERGED') return ''
      const inHead = HEAD.startsWith(commit) || (given.headIsMainMergeOfMarked === true && commit === marked)
      if (tip === 'origin/main' ? commit === 'main-tip' || (pr.state === 'MERGED' && inHead) : tip === HEAD && inHead) return ''
      throw failsWith('exit 1')
    }
    if (command.startsWith('rev-list --parents')) return given.headIsMainMergeOfMarked ? `${HEAD} ${marked} main-tip` : ''
    if (command.startsWith('rev-list --count')) return given.migrations ? '1' : '0'
    if (command === 'rev-parse origin/main') return MERGE_COMMIT
    if (given.mergeHasHandEdit && command.startsWith('merge-tree')) return 'tree-2'
    // Every other tree is the same tree, so a merge of main is a clean one.
    if (/^(merge-tree|rev-parse)/.test(command)) return 'tree-1'
    if (command.startsWith('diff --name-only')) {
      return Object.keys(given.migrations ?? {}).map(name => `prisma/migrations/${name}/migration.sql`).join('\n')
    }
    if (command.startsWith('show origin/main:prisma/migrations/')) return given.migrations?.[command.split('/')[3]] ?? ''
    // The npm publish check is its own rule (ADEV-1312) and best effort: nothing to publish here.
    if (command.startsWith('show')) throw failsWith('no package here')
    return refuse(`command: git ${command}`)
  }

  const execFileSync = (command: string, args: string[], init: { env?: NodeJS.ProcessEnv } = {}) => {
    if (command === 'gh') return gh(args, (init.env ?? process.env).GH_TOKEN)
    if (command === 'git') return git(args)
    // The list-chat message and the core fixture sync: separate scripts, not decisions.
    if (command === 'npx' && /post-list-message|sync-core-fixtures/.test(args.join(' '))) return ''
    return refuse(`command: ${command} ${args.join(' ')}`)
  }

  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const { pathname, searchParams } = new URL(input instanceof Request ? input.url : String(input))
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : {}
    if (pathname === '/api/v1/oauth/token') return json({ access_token: 'fake', expires_in: 3600 })
    if (pathname === '/api/health') return json({ commitSha: OTHER })
    if (pathname === '/api/v1/custom-agents/agents') return json({ agents: [] })
    // Nothing stored: the tick falls back to the documented Astrid policy.
    if (/\/(orchestration-policy|goals)$/.test(pathname)) return json({})
    if (pathname === '/api/v1/tasks') {
      const onBoard = given.withReadyNeighbour ? [task, neighbourTask] : [task]
      return json({ tasks: searchParams.get('listId') === BOARD ? onBoard : [] })
    }
    if (/^\/api\/v1\/tasks\/(task-2|ADEV-2)(\/comments)?$/.test(pathname)) {
      const onComments = pathname.endsWith('/comments')
      if (method === 'GET') return json(onComments ? { comments: neighbourComments } : { task: neighbourTask })
      if (onComments) neighbourComments.push({ content: body.content, createdAt: at(0), authorId: body.aiAgentId, author: agent })
      else if (body.statusRole) neighbourTask.statusRole = body.statusRole
      return json({ task: neighbourTask })
    }
    if (/^\/api\/v1\/tasks\/ADEV-3(\/comments)?$/.test(pathname) && method === 'GET') {
      return json(pathname.endsWith('/comments') ? { comments: [] }
        : { task: { ...task, id: 'ADEV-3', identifier: 'ADEV-3', lists: [{ id: 'another-board', ownerId: OWNER }] } })
    }
    if (pathname.endsWith('/comments')) {
      if (method === 'GET') return given.commentsStatus ? json({}, given.commentsStatus) : json({ comments })
      did.push(`commented: ${String(body.content).split('\n')[0]}`)
      comments.push({ content: body.content, createdAt: at(0), authorId: body.aiAgentId, author: agent })
      return json({})
    }
    if (pathname.endsWith('/approvals') && method === 'POST') {
      did.push(`asked for approval to ${body.action} ${body.sha}`)
      return json({}, 201)
    }
    if (/^\/api\/v1\/tasks\/[^/]+$/.test(pathname)) {
      if (method === 'PUT') {
        did.push(`moved the task to ${body.statusRole}${body.assigneeId ? `, assigned to ${body.assigneeId}` : ''}`)
        if (body.statusRole) task.statusRole = body.statusRole
        if (body.assigneeId) task.assignee = { id: body.assigneeId }
        return json({ task })
      }
      return given.taskStatus ? json({}, given.taskStatus) : json({ task })
    }
    return refuse(`request: ${method} ${pathname}`)
  }

  const argv = process.argv
  process.argv = ['node', 'land-and-deploy.ts', '--list-id', BOARD,
    ...(path === 'core' ? ['--core-repo', REPOS.core] : []),
    ...(path === 'android' ? ['--merge-repo', `${REPOS.android}=android-board`] : []),
    ...(dryRun ? ['--dry-run'] : [])]
  vi.stubEnv('GH_TOKEN', 'job')
  vi.stubEnv('ASTRID_CORE_GH_TOKEN', 'core')
  vi.stubEnv('ASTRID_SIBLING_GH_TOKEN', 'sibling')
  vi.stubEnv('ASTRID_LANDER_GH_TOKEN', lander ? LANDER : '')
  vi.stubEnv('ASTRID_OAUTH_CLIENT_ID', 'fake')
  vi.stubEnv('ASTRID_OAUTH_CLIENT_SECRET', 'fake')
  vi.stubEnv('CLAUDE_AGENT_ID', AGENT)
  vi.stubEnv('GITHUB_ACTIONS', '')
  vi.stubEnv('GITHUB_OUTPUT', 'fake-output')
  vi.stubGlobal('fetch', fetchImpl)
  const print = (...args: unknown[]) => { lines.push(args.join(' ')) }
  const say = vi.spyOn(console, 'log').mockImplementation(print)
  const complain = vi.spyOn(console, 'error').mockImplementation(print)
  vi.doMock('child_process', async original => ({ ...(await original<typeof import('child_process')>()), execFileSync }))
  vi.doMock('fs', async original => ({
    ...(await original<typeof import('fs')>()),
    appendFileSync: (_file: string, text: string) => { outputs.push(...text.trim().split('\n')) },
  }))
  // A developer's .env.local must not reach a test: it holds real credentials.
  vi.doMock('@/scripts/lib/load-env', () => ({ loadScriptEnv: () => ({ path: null, overridden: [] }) }))
  vi.resetModules()

  // The first exit is the tick's answer; the real script ends there.
  let exited: (code: number) => void = () => {}
  const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { exited(code ?? 0) }) as never)
  try {
    const exitCode = await new Promise<number>((resolve, reject) => {
      exited = resolve
      import('@/scripts/land-and-deploy').catch(reject)
    })
    if (unexpected.length) throw new Error(`unexpected ${unexpected[0]}\n${lines.join('\n')}`)
    const short = (sha: string) => new RegExp(`${sha.slice(0, 8)}0*`, 'g')
    const neutral = (text: string) => text.trim()
      .replaceAll(`${repo}#${number}`, 'the PR').replaceAll(`PR #${number}`, 'the PR').replaceAll(`#${number}`, 'the PR')
      .replace(short(HEAD), '<head>').replace(short(OTHER), '<other>').replace(short(MERGE_COMMIT), '<main>')
      .replace(/ADEV-1\b(?!-)/g, 'the task').replaceAll(repo, '<repo>')
    const body = lines.map(neutral)
    // The closing report repeats these lines for the list chat.
    const report = body.findIndex(line => line.startsWith('**Scheduled'))
    return {
      exitCode,
      outputs,
      did: did.map(neutral),
      report: report === -1 ? '' : body.slice(report).join('\n'),
      said: (report === -1 ? body : body.slice(0, report)).filter(line => /the PR|the task|migration|failed:/.test(line) && !/publish/.test(line)),
    }
  } finally {
    process.argv = argv
    exit.mockRestore()
    say.mockRestore()
    complain.mockRestore()
    vi.doUnmock('child_process')
    vi.doUnmock('fs')
    vi.doUnmock('@/scripts/lib/load-env')
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
}
