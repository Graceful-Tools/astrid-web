/**
 * The loop recipes as plain strings — the commands a harness runs to connect
 * to the queue, and the line that runs it on a schedule.
 *
 * These used to be built inline inside `AgentLoopRecipes` (JSX), which meant
 * only a React tree could read them. /starthere also serves a plain-markdown
 * copy for agents to follow (`/starthere.md`), and that copy must be the SAME
 * commands, not a retyped second set — a guide an agent follows literally is
 * exactly where a drifted flag turns into a setup that silently never works.
 * So both surfaces build from here, alongside the canonical queue skill.
 *
 * The queue gate below is one `astrid-agent queue` call from
 * @gracefultools/astrid-sdk (AWTD-1691, ADEV-8); the wake rule lives in the
 * SDK's verdict.ts, not in shell.
 */

import { BRAND } from '@/lib/brand/config'
import { ORCHESTRATION_GUIDANCE, queueContractLine } from '@/lib/agent-skill/astrid-queue-skill'
import { ANY_AGENT_MAILBOX, WAKE_EVENT_TYPE } from '@/lib/agent-wake-event'

/** Harnesses that connect over MCP and poll the queue on a schedule. */
export type LoopHarness = 'claude-code' | 'copilot' | 'codex' | 'muse'

export interface LoopRecipeOptions {
  /** Agent mailbox the loop polls, e.g. "claude". */
  mailbox: string
  /** Absolute origin, e.g. https://www.astrid.cc */
  origin: string
  /** Scope the loop to one list. */
  listId?: string | null
  /** The list's `agentClaimRequired` setting (AWTD-1688). */
  claimRequired?: boolean | null
}

/** MCP server name every recipe registers, so one harness ends up with one entry. */
export function mcpServerName(): string {
  return BRAND.wordmark.toLowerCase()
}

export function mcpUrlFor(origin: string): string {
  return `${origin}/mcp`
}

/** Step 1: the command that registers the remote MCP server and starts its OAuth. */
export function loopConnectCommand(harness: LoopHarness, origin: string): string {
  const name = mcpServerName()
  const url = mcpUrlFor(origin)
  switch (harness) {
    case 'claude-code':
      return `claude mcp add --transport http ${name} ${url}`
    case 'copilot':
      return `copilot mcp add --transport http ${name} ${url}`
    case 'codex':
      return `codex mcp add ${name} --url ${url}
codex mcp login ${name}`
    case 'muse':
      return `muse mcp add ${name} --url ${url}
muse mcp login ${name}`
  }
}

/** Step 3: the unattended schedule line (cron every 30 minutes). */
export function loopScheduleCommand(harness: LoopHarness, options: LoopRecipeOptions): string {
  const name = mcpServerName()
  const line = queueContractLine({ mailbox: options.mailbox, listId: options.listId, claimRequired: options.claimRequired })
  const log = `>> ~/${name}-loop.log 2>&1`
  switch (harness) {
    case 'claude-code':
      return `*/30 * * * * cd ~/code/your-project && claude -p "/${name}-queue" ${log}`
    case 'copilot':
      return `*/30 * * * * cd ~/code/your-project && copilot -p "${line}" --allow-all-tools ${log}`
    case 'codex':
      return `*/30 * * * * cd ~/code/your-project && codex exec --sandbox workspace-write "${line}" ${log}`
    case 'muse':
      // Muse parses options on the SUBCOMMAND, not the root, so the flags
      // follow `exec` and its prompt. --disable-approval is what makes an
      // unattended run possible while keeping the CLI's own sandbox; --yolo
      // would drop the sandbox too and is not appropriate on a laptop.
      return `*/30 * * * * cd ~/code/your-project && muse exec "${line}" --disable-approval ${log}`
  }
}

/** Claude Code's in-session alternative to cron. */
export function claudeCodeLoopCommand(): string {
  return `/loop 30m /${mcpServerName()}-queue`
}

/** Repository Actions secret names the queue gate reads. */
export const ACTIONS_SECRET_NAMES = {
  clientId: 'ASTRID_CLIENT_ID',
  clientSecret: 'ASTRID_CLIENT_SECRET',
} as const

/**
 * Where a generated gate keeps the reply keys it has already woken for, carried
 * between runs with actions/cache (AWTD-1560).
 */
const WAKE_DIR = '.astrid-wake'

/** The runner every generated gate calls: `astrid-agent queue`, major 1 (AWTD-1691). */
const QUEUE_RUNNER = 'npx --yes --package=@gracefultools/astrid-sdk@1 astrid-agent queue'

/**
 * The gate's wake decision: one `astrid-agent queue` call (ADEV-8).
 *
 * The SDK decides (verdict.ts): wake on Ready work, or on an unanswered reply
 * (task comment or list-chat message) this gate has not already woken for, never
 * on `runnable.incomplete` alone. Each reply key wakes one run; the seen file in
 * ${WAKE_DIR} is carried between runs by actions/cache. Exit 0 is work, 3 is
 * idle, anything else fails the job: a queue that could not be read is never
 * treated as an idle one.
 */
function wakeDecision({ mailbox, listId }: Pick<LoopRecipeOptions, 'mailbox' | 'listId'>): string {
  const list = listId ? ` --list ${listId}` : ''
  return `          mkdir -p ${WAKE_DIR}
          CODE=0
          ${QUEUE_RUNNER} --agent ${mailbox}${list} \\
            --seen ${WAKE_DIR}/seen.json --write-seen > queue.json || CODE=$?
          case "$CODE" in
            0) echo "has-work=true" >> "$GITHUB_OUTPUT" ;;
            3) echo "has-work=false" >> "$GITHUB_OUTPUT" ;;
            *) echo "::error::astrid-agent queue could not read the queue (exit $CODE)"; exit "$CODE" ;;
          esac`
}

/** The cache steps around a gate's queue read, so the seen set survives between runs. */
function wakeCacheSteps(mailbox: string): { restore: string; save: string } {
  const key = `astrid-wake-${mailbox}`
  return {
    restore: `      - name: Restore the replies this gate already woke for
        uses: actions/cache/restore@v4
        with:
          path: ${WAKE_DIR}
          key: ${key}-\${{ github.run_id }}
          restore-keys: ${key}-`,
    save: `      - name: Remember them for the next run
        if: always()
        uses: actions/cache/save@v4
        with:
          path: ${WAKE_DIR}
          key: ${key}-\${{ github.run_id }}`,
  }
}

/**
 * The triggers every generated workflow shares: the 30-minute cron, a manual
 * run, and the event wake lib/agent-wake.ts sends to the board's repository
 * (ADEV-102). Without the wake trigger the dispatch reached nothing and a
 * Ready task waited for the cron, which GitHub often skips.
 */
const WORKFLOW_TRIGGERS = `on:
  schedule:
    - cron: "*/30 * * * *"
  workflow_dispatch:
  repository_dispatch:
    types: [${WAKE_EVENT_TYPE}]`

/**
 * The gate job's condition: a wake runs it only when addressed to this
 * mailbox or to `any` (ADEV-102). One repository can hold a Claude and a
 * Copilot workflow; a wake for one must not start the other's paid session.
 * A skipped gate skips the agent job that needs it. Cron and manual runs
 * always read the queue.
 */
function wakeGateCondition(mailbox: string): string {
  const mailboxes = JSON.stringify([mailbox, ANY_AGENT_MAILBOX])
  return `\${{ github.event_name != 'repository_dispatch' || contains(fromJSON('${mailboxes}'), github.event.client_payload.mailbox) }}`
}

/** The GitHub Actions queue-gate workflow file (path + YAML). */
export function actionsQueueGateWorkflow(options: LoopRecipeOptions): { path: string; content: string } {
  const name = mcpServerName()
  const { origin, mailbox } = options
  const clientId = `\${{ secrets.${ACTIONS_SECRET_NAMES.clientId} }}`
  const clientSecret = `\${{ secrets.${ACTIONS_SECRET_NAMES.clientSecret} }}`
  const path = `.github/workflows/${name}-queue.yml`
  const cache = wakeCacheSteps(mailbox)
  return {
    path,
    content: `name: ${BRAND.appName} queue gate
${WORKFLOW_TRIGGERS}

jobs:
  queue-gate:
    if: ${wakeGateCondition(mailbox)}
    runs-on: ubuntu-latest
    outputs:
      has-work: \${{ steps.queue.outputs.has-work }}
    steps:
${cache.restore}
      - name: Read the queue
        id: queue
        env:
          ASTRID_CLIENT_ID: ${clientId}
          ASTRID_CLIENT_SECRET: ${clientSecret}
          ASTRID_API_URL: ${origin}
        run: |
${wakeDecision(options)}
${cache.save}

  run-your-agent:
    needs: queue-gate
    if: needs.queue-gate.outputs.has-work == 'true'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      # Replace this step with your existing supported agent job — the gate
      # only decides whether that job starts.
      - run: echo "Queue has Ready work or a new reply - start your agent job"`,
  }
}

/** The secret `claude setup-token` produces for the official Claude action. */
export const CLAUDE_OAUTH_SECRET = 'CLAUDE_CODE_OAUTH_TOKEN'

/**
 * What a hosted agent job is told: the queue contract, the PR hand-off, and the board's
 * orchestration policy for anything past the PR (AWTD-1693). It used to end "Never merge or
 * deploy"; the policy now decides, and its default is still never.
 */
function actionsAgentPrompt({ mailbox, listId, claimRequired }: LoopRecipeOptions): string {
  return `${queueContractLine({ mailbox, listId, claimRequired })} For a task that changes code: work on a new branch named after its identifier, commit, push, open a pull request with gh, and put the PR link in your completion comment. For a review task, post your findings on the existing pull request and on the task instead; there is nothing to commit. ${ORCHESTRATION_GUIDANCE}`
}

/**
 * The gate job both hosted workflows share: one queue request with the
 * agent-bound token, and `has-work` for the agent job to wait on. A quiet half
 * hour costs one HTTP call and none of the user's plan.
 */
function bearerQueueGateJob(options: LoopRecipeOptions): string {
  const { origin, mailbox } = options
  const clientId = `\${{ secrets.${ACTIONS_SECRET_NAMES.clientId} }}`
  const clientSecret = `\${{ secrets.${ACTIONS_SECRET_NAMES.clientSecret} }}`
  const cache = wakeCacheSteps(mailbox)
  return `  queue-gate:
    if: ${wakeGateCondition(mailbox)}
    runs-on: ubuntu-latest
    outputs:
      has-work: \${{ steps.queue.outputs.has-work }}
    steps:
${cache.restore}
      - name: Is anything queued for ${mailbox}?
        id: queue
        env:
          ASTRID_CLIENT_ID: ${clientId}
          ASTRID_CLIENT_SECRET: ${clientSecret}
          ASTRID_API_URL: ${origin}
        run: |
${wakeDecision(options)}
${cache.save}`
}

/**
 * The step both hosted workers share: trade the key and secret for a short-lived
 * access token and write the MCP config that carries it as a bearer header
 * (ADEV-423). `jq` builds the JSON, so the shell never quotes a value into it.
 */
function mcpConfigStep(label: string, origin: string, name: string, serverExtra: string): string {
  return `      - name: Connect ${label} to ${BRAND.appName}
        env:
          ASTRID_CLIENT_ID: \${{ secrets.${ACTIONS_SECRET_NAMES.clientId} }}
          ASTRID_CLIENT_SECRET: \${{ secrets.${ACTIONS_SECRET_NAMES.clientSecret} }}
        run: |
          TOKEN=$(curl -fsS -X POST "${origin}/api/v1/oauth/token" \\
            -d grant_type=client_credentials \\
            --data-urlencode "client_id=$ASTRID_CLIENT_ID" \\
            --data-urlencode "client_secret=$ASTRID_CLIENT_SECRET" | jq -er .access_token)
          echo "::add-mask::$TOKEN"
          jq -n --arg url "${origin}/mcp" --arg auth "Bearer $TOKEN" \\
            '{mcpServers: {${name}: {type: "http", url: $url, headers: {Authorization: $auth}${serverExtra}}}}' \\
            > "$RUNNER_TEMP/${name}-mcp.json"`
}

/**
 * A complete GitHub Actions workflow that runs Claude Code on the user's own
 * Claude plan, with no machine left on (AWTD-1494).
 *
 * Two jobs. The gate asks the queue with one HTTP request and stops when it is
 * empty, so a quiet half hour costs no Claude usage. The worker runs the
 * official `anthropics/claude-code-action@v1` (inputs verified against its
 * action.yml: claude_code_oauth_token, prompt, claude_args) connected to this
 * server's MCP with an agent-bound access token. The same token reads the
 * queue: REST accepts an `astrid_mcp_` bearer, so it is ONE secret, not two.
 *
 * GitHub does not start other workflows for a PR opened with the job's own
 * GITHUB_TOKEN, so CI on those PRs needs a re-run or a PAT — said in the
 * guide rather than hidden here.
 */
export function actionsClaudeCodeWorkflow(options: LoopRecipeOptions): { path: string; content: string } {
  const name = mcpServerName()
  const { origin } = options
  const claudeSecret = `\${{ secrets.${CLAUDE_OAUTH_SECRET} }}`
  const prompt = actionsAgentPrompt(options)
  return {
    path: `.github/workflows/${name}-claude.yml`,
    content: `name: ${BRAND.appName} queue — Claude Code
${WORKFLOW_TRIGGERS}

concurrency:
  group: ${name}-claude
  cancel-in-progress: false

jobs:
${bearerQueueGateJob(options)}

  claude:
    needs: queue-gate
    if: needs.queue-gate.outputs.has-work == 'true'
    runs-on: ubuntu-latest
    timeout-minutes: 60
    permissions:
      contents: write
      pull-requests: write
      id-token: write
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
${mcpConfigStep('Claude Code', origin, name, '')}
      - uses: anthropics/claude-code-action@v1
        env:
          GH_TOKEN: \${{ github.token }}
        with:
          claude_code_oauth_token: ${claudeSecret}
          prompt: "${prompt.replace(/"/g, '\\"')}"
          claude_args: >-
            --mcp-config \${{ runner.temp }}/${name}-mcp.json
            --allowedTools "mcp__${name},Bash,Edit,Write,Read,Glob,Grep"
            --max-turns 120`,
  }
}

/**
 * Copilot CLI reads its plan credential from this: a fine-grained personal
 * access token with the account permission "Copilot Requests". It outranks
 * GH_TOKEN, so `gh` in the same step keeps the job's own token.
 */
export const COPILOT_TOKEN_SECRET = 'COPILOT_GITHUB_TOKEN'

/**
 * The Copilot CLI counterpart of `actionsClaudeCodeWorkflow` (AWTD-1502):
 * same gate, same single agent-bound token, billed to the user's Copilot plan.
 *
 * Flags verified against Copilot CLI 1.0.99 `--help` (2026-11-02): `-p` is
 * non-interactive; `--additional-mcp-config @file` adds a server for this run
 * in the JSON shape `copilot mcp add --transport http --header` writes;
 * `--allow-all-tools` and `--no-ask-user` keep it from stopping for a person.
 */
export function actionsCopilotWorkflow(options: LoopRecipeOptions): { path: string; content: string } {
  const name = mcpServerName()
  const { origin } = options
  const copilotSecret = `\${{ secrets.${COPILOT_TOKEN_SECRET} }}`
  const prompt = actionsAgentPrompt(options)
  return {
    path: `.github/workflows/${name}-copilot.yml`,
    content: `name: ${BRAND.appName} queue — Copilot CLI
${WORKFLOW_TRIGGERS}

concurrency:
  group: ${name}-copilot
  cancel-in-progress: false

jobs:
${bearerQueueGateJob(options)}

  copilot:
    needs: queue-gate
    if: needs.queue-gate.outputs.has-work == 'true'
    runs-on: ubuntu-latest
    timeout-minutes: 60
    permissions:
      contents: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Install Copilot CLI
        run: npm install -g @github/copilot
${mcpConfigStep('Copilot CLI', origin, name, ', tools: ["*"]')}
      - name: Work the queue
        env:
          ${COPILOT_TOKEN_SECRET}: ${copilotSecret}
          GH_TOKEN: \${{ github.token }}
          # An env var, not an inline argument, so no shell quoting can bend it.
          PROMPT: "${prompt.replace(/"/g, '\\"')}"
        run: >-
          copilot -p "$PROMPT"
          --additional-mcp-config "@$RUNNER_TEMP/${name}-mcp.json"
          --allow-all-tools
          --no-ask-user`,
  }
}
