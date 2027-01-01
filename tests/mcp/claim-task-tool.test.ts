import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { createHash } from 'node:crypto'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import AstridMCPServerOAuth from '@/mcp/mcp-server-oauth'
import { getOAuthMcpTools, OAUTH_MCP_TOOLS } from '@/mcp/tool-definitions'

function stubFetch(json: unknown, status = 200) {
  const statusText = new Map([
    [400, 'Bad Request'],
    [401, 'Unauthorized'],
    [403, 'Forbidden'],
    [404, 'Not Found'],
    [405, 'Method Not Allowed'],
    [409, 'Conflict'],
    [500, 'Internal Server Error'],
    [501, 'Not Implemented'],
  ]).get(status) || ''
  const fetchMock = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    statusText,
    json: async () => json,
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

async function callTool(server: AstridMCPServerOAuth, name: string, args: unknown) {
  const handler = (server as any).server._requestHandlers.get('tools/call')
  return handler({ method: 'tools/call', params: { name, arguments: args } }, {})
}

const urlOf = (fetchMock: Mock) => String(fetchMock.mock.calls[0][0])
const bodyOf = (fetchMock: Mock) => JSON.parse(String(fetchMock.mock.calls[0][1].body))

describe('MCP claim_task tool (AWTD-1557)', () => {
  afterEach(() => vi.unstubAllEnvs())

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('registers and proxies the atomic claim action', async () => {
    vi.stubEnv('ASTRID_AGENT_CLAIM_API', 'on')
    vi.stubEnv('ASTRID_DEVICE_LABEL', 'Jons-MacBook-Air')
    vi.stubEnv('ASTRID_SESSION_LABEL', 'pid 811')
    // A local session fixture: on GitHub Actions the identity would add the run's sessionUrl.
    vi.stubEnv('GITHUB_ACTIONS', 'false')
    const apiResult = { outcome: 'claimed', task: { id: 'task-1', statusRole: 'doing' } }
    const fetchMock = stubFetch(apiResult)
    const server = new AstridMCPServerOAuth({ accessToken: 'astrid_mcp_test' })
    // The stdio server (run()) is one agent session on one machine; stand in for its transport.
    Object.defineProperty((server as unknown as { server: object }).server, 'transport', {
      get: () => Object.create(StdioServerTransport.prototype),
    })

    const result = await callTool(server, 'claim_task', {
      taskId: 'task-1',
      action: 'claim',
      agent: 'copilot',
    })
    const listTools = (server as any).server._requestHandlers.get('tools/list')
    const { tools } = await listTools({ method: 'tools/list', params: {} }, {})

    expect(getOAuthMcpTools()).toEqual(tools)
    expect(JSON.stringify(tools)).toContain('"claim_task"')
    expect(result.isError).toBeFalsy()
    expect(urlOf(fetchMock)).toMatch(/\/api\/v1\/tasks\/task-1\/claim$/)
    expect(fetchMock.mock.calls[0][1].method).toBe('POST')
    expect(bodyOf(fetchMock)).toEqual({
      action: 'claim',
      agentMailbox: 'copilot',
      // ADEV-676: this MCP server is one agent session; a claim says which device and session.
      device: 'Jons-MacBook-Air',
      session: 'pid 811',
    })
    expect(JSON.parse(result.content[0].text)).toEqual(apiResult)
  })

  it('ADEV-676: only a claim carries the device and session; a heartbeat stays as it was', async () => {
    vi.stubEnv('ASTRID_AGENT_CLAIM_API', 'on')
    vi.stubEnv('ASTRID_DEVICE_LABEL', 'Jons-MacBook-Air')
    const fetchMock = stubFetch({ outcome: 'renewed', task: null })
    const server = new AstridMCPServerOAuth({ accessToken: 'astrid_mcp_test' })
    await callTool(server, 'claim_task', { taskId: 'task-1', action: 'heartbeat', agent: 'claude' })
    expect(bodyOf(fetchMock)).toEqual({ action: 'heartbeat', agentMailbox: 'claude' })
  })

  it('ADEV-676: the hosted /mcp server never stamps its own machine on a claim', async () => {
    vi.stubEnv('ASTRID_AGENT_CLAIM_API', 'on')
    vi.stubEnv('ASTRID_DEVICE_LABEL', 'web-server-host')
    vi.stubEnv('ASTRID_SESSION_LABEL', 'pid 1')
    const fetchMock = stubFetch({ outcome: 'claimed', task: null })
    // Built per HTTP request, never run() over stdio.
    const server = new AstridMCPServerOAuth({ accessToken: 'astrid_mcp_test' })
    await callTool(server, 'claim_task', { taskId: 'task-1', action: 'claim', agent: 'claude', worker: 'win/codex/1' })
    expect(bodyOf(fetchMock)).toEqual({ action: 'claim', agentMailbox: 'claude', workerId: 'win/codex/1' })
  })

  it.each([
    ['conflict', 409],
    ['not_ready', 409],
    ['forbidden', 403],
    ['not_found', 404],
  ] as const)('returns %s outcomes as normal tool results (AWTD-1557)', async (outcome, status) => {
    vi.stubEnv('ASTRID_AGENT_CLAIM_API', 'on')
    const apiResult = { outcome, task: null }
    stubFetch(apiResult, status)
    const server = new AstridMCPServerOAuth({ accessToken: 'astrid_mcp_test' })

    const result = await callTool(server, 'claim_task', { taskId: 'task-1', action: 'claim' })

    expect(result.isError).toBeFalsy()
    expect(JSON.parse(result.content[0].text)).toEqual(apiResult)
  })

  it('keeps server failures as tool errors (AWTD-1557)', async () => {
    vi.stubEnv('ASTRID_AGENT_CLAIM_API', 'on')
    stubFetch({ error: 'Internal Server Error' }, 500)
    const server = new AstridMCPServerOAuth({ accessToken: 'astrid_mcp_test' })

    const result = await callTool(server, 'claim_task', { taskId: 'task-1', action: 'claim' })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toMatch(/Internal Server Error/)
  })

  it.each([
    [400, 'Bad Request'],
    [401, 'Unauthorized'],
  ])('keeps HTTP %i failures without an outcome as tool errors (AWTD-1557)', async (status, error) => {
    vi.stubEnv('ASTRID_AGENT_CLAIM_API', 'on')
    stubFetch({ error }, status)
    const server = new AstridMCPServerOAuth({ accessToken: 'astrid_mcp_test' })

    const result = await callTool(server, 'claim_task', { taskId: 'task-1', action: 'claim' })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain(error)
  })

  it('lists claim_task with no env flag, and leaves every other tool as it was (AWTD-1688)', async () => {
    vi.stubEnv('ASTRID_AGENT_CLAIM_API', '')
    const server = new AstridMCPServerOAuth({ accessToken: 'astrid_mcp_test' })
    const listTools = (server as any).server._requestHandlers.get('tools/list')
    const { tools } = await listTools({ method: 'tools/list', params: {} }, {})

    const claimTool = tools.find((tool: { name: string }) => tool.name === 'claim_task')
    expect(claimTool?.inputSchema.properties.action.enum).toEqual(['claim', 'resume', 'release', 'heartbeat'])
    expect(tools.filter((tool: { name: string }) => tool.name !== 'claim_task')).toEqual([...OAUTH_MCP_TOOLS])
    // get_agent_queue now explains runnable: held at the 2026-11-10 review, released by
    // Jon's option 1 on 2026-11-13 (AWTD-1560). Replies want an answer; incomplete is
    // reported, never work on its own.
    const queueDescription = tools.find((tool: { name: string }) => tool.name === 'get_agent_queue')?.description
    expect(queueDescription).toContain('"attention"')
    expect(queueDescription).toContain('not work by itself')
    // Re-pinned for the Waiting rules (Jon, 2026-11-12): create_task / update_task gained
    // keepAssignee and waitOnTaskId and their statusRole descriptions name the wait condition;
    // add_blocker / remove_blocker say the server wakes the task, not a sweep.
    // Re-pinned for AWTD-1560 (2026-11-14): get_agent_queue explains runnable.
    // AWTD-1688 adds claim_task alongside and changes none of these.
    // Re-pinned for AWTD-1686 (2026-11-16): handoff_task added beside the blocker tools.
    // Re-pinned for AWTD-1693 (2026-11-16): get_orchestration_policy appended; no existing tool changed.
    // Re-pinned for ADEV-178 (2026-11-21): add_comment's Decision hint teaches the traffic-light method.
    // Re-pinned for ADEV-179 (2026-11-21): get_project_goals appended; no existing tool changed.
    // Re-pinned for ADEV-182 (2026-11-22): update_goal_measure appended after gather_decision_evidence; no existing tool changed.
    // Re-pinned for ADEV-283 (2026-11-26): the five goal-signal tools appended after update_goal_measure; no existing tool changed.
    // Re-pinned for ADEV-358: list_project_connectors and link_measurement_source appended after the goal-signal tools.
    // Re-pinned for ADEV-345: optional `agent` on create_task_attachment_upload and handoff_task.
    // Re-pinned for AWTD-1553: optional compact/maxDescriptionChars/limit/before on the three read tools.
    // Re-pinned for ADEV-445: update_goal_measure takes `state` (ok / breached) beside `current`.
    // Re-pinned for ADEV-452: get_agent_queue takes optional spillListIds and capabilities.
    // Re-pinned for get_tasks incomplete filtering and cursor paging.
    // Re-pinned for ADEV-583: update_task takes optional closedReason (won't-do).
    // Re-pinned for ADEV-1364: get_my_tasks appended; get_lists answers id and name, with search, limit and full.
    // Re-pinned for ADEV-1380: handoff_task takes toAgent, finished, next and worker; only taskId is always required.
    // Re-pinned for ADEV-1543: update_task's closedReason text says what completed: false and null do.
    // Re-pinned for ADEV-1581: get_list_members and the four project-member tools; no existing tool changed.
    // Re-pinned for ADEV-1683: those five tools' descriptions say what they do with agents; no schema changed.
    expect(createHash('sha256').update(JSON.stringify(OAUTH_MCP_TOOLS)).digest('hex')).toBe(
      '08c679f87c24152683f79209bcef6cd371c7efe9a3145ec56ba31b2698c90d1b',
    )
  })

  it('proxies a heartbeat with no env flag (AWTD-1688)', async () => {
    vi.stubEnv('ASTRID_AGENT_CLAIM_API', '')
    const apiResult = { outcome: 'renewed', task: { id: 'task-1', statusRole: 'doing' } }
    const fetchMock = stubFetch(apiResult)
    const server = new AstridMCPServerOAuth({ accessToken: 'astrid_mcp_test' })

    const result = await callTool(server, 'claim_task', { taskId: 'task-1', action: 'heartbeat', agent: 'claude' })

    expect(result.isError).toBeFalsy()
    expect(bodyOf(fetchMock)).toEqual({ action: 'heartbeat', agentMailbox: 'claude' })
    expect(JSON.parse(result.content[0].text)).toEqual(apiResult)
  })
})
