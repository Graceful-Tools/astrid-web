import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { UITEST_ACCOUNT_EMAIL, UITEST_FIXTURE_TASKS } from '@/lib/uitest-fixtures'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, requireSafeTestDatabaseUrl, runPrefix } from './support/db'

/**
 * ADEV-1728: repo scripts read and write through Prisma 8. Each runs here as it does by hand, in a
 * process of its own, which also shows that it exits: one that leaves a connection open would hang
 * until the time limit. Some of them reach production, so each is also shown to write nothing
 * without `--apply`.
 */
const prefix = runPrefix('scripts-prisma8')
const AN_HOUR = 3_600_000
/** Not UTC, as on a laptop: a timestamp must be stored the same from there. */
const ELSEWHERE = 'America/Los_Angeles'

let prisma: PrismaClient

/**
 * In an empty folder, and that matters: the scripts load `.env.local` from where they are started, and
 * it wins over what is passed here. From the repo on a developer's machine, `--apply` would then
 * change the database that file names, which can be production.
 */
const emptyFolder = mkdtempSync(join(tmpdir(), 'adev-1728-'))

function run(script: string, args: string[] = [], env: Record<string, string> = {}): string {
  const url = requireSafeTestDatabaseUrl()
  const root = process.cwd()
  const ran = spawnSync(join(root, 'node_modules/.bin/tsx'), ['--tsconfig', join(root, 'tsconfig.json'), join(root, 'scripts', script), ...args], {
    cwd: emptyFolder,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      DATABASE_URL: url,
      DATABASE_URL_DIRECT: url,
      DATABASE_URL_PROD: url,
      TZ: ELSEWHERE,
      ...env,
    },
  })
  expect(ran.status, `${script} ${args.join(' ')}\n${ran.stdout}\n${ran.stderr}`).toBe(0)
  return ran.stdout
}

const person = (name: string, data: Partial<Parameters<typeof buildUserCreate>[0]> = {}) =>
  prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}@example.test`, ...data }) })

beforeAll(async () => {
  prisma = await connectAppPrisma()
})

afterAll(async () => {
  rmSync(emptyFolder, { recursive: true, force: true })
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('withScriptPrisma (ADEV-1728)', () => {
  it('reads and writes a date as UTC wherever the machine is, through a model and through SQL', async () => {
    const before = process.env.TZ
    process.env.TZ = ELSEWHERE
    try {
      const at = new Date(Math.floor(Date.now() / 1000) * 1000)
      const asUtc = at.toISOString().slice(0, 19).replace('T', ' ')
      expect(at.getTimezoneOffset()).not.toBe(0)
      const { withScriptPrisma } = await import('@/scripts/lib/script-prisma')
      const { id } = await person('utc')
      await withScriptPrisma(async ({ models, raw }) => {
        const stored = async () => (await prisma.$queryRaw<Array<{ text: string }>>`
          SELECT "emailVerified"::text AS text FROM "User" WHERE id = ${id}`)[0].text

        await models.User.where({ id }).updateAndCount({ emailVerified: at })
        expect(await stored()).toBe(asUtc)
        await raw.$executeRawUnsafe(`UPDATE "User" SET "emailVerified" = NULL WHERE id = $1`, id)
        expect(await raw.$executeRawUnsafe(`UPDATE "User" SET "emailVerified" = $1 WHERE id = $2`, at, id)).toBe(1)
        expect(await stored()).toBe(asUtc)

        expect((await models.User.first({ id }))?.emailVerified).toEqual(at)
        expect(await raw.$queryRawUnsafe(`SELECT "emailVerified" AS at FROM "User" WHERE id = $1`, id)).toEqual([{ at }])
      }, { url: requireSafeTestDatabaseUrl() })
    } finally {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
  })
})

describe('scripts that change stored records (ADEV-1728)', () => {
  it('expire-stale-auth-records clears what has expired, and only that', async () => {
    const past = new Date(Date.now() - AN_HOUR)
    const future = new Date(Date.now() + AN_HOUR)
    const stale = await person('stale', { emailVerificationToken: `${prefix}-stale`, emailTokenExpiresAt: past })
    const fresh = await person('fresh', { emailVerificationToken: `${prefix}-fresh`, emailTokenExpiresAt: future })
    const invite = (name: string, expiresAt: Date) => prisma.invitation.create({
      data: { email: `${prefix}-${name}@example.test`, token: `${prefix}-${name}`, type: 'WORKSPACE_INVITE',senderId: fresh.id, expiresAt },
    })
    const old = await invite('old', past)
    const open = await invite('open', future)
    const state = async () => ({
      tokens: [
        (await prisma.user.findUniqueOrThrow({ where: { id: stale.id } })).emailVerificationToken,
        (await prisma.user.findUniqueOrThrow({ where: { id: fresh.id } })).emailVerificationToken,
      ],
      invitations: [
        (await prisma.invitation.findUniqueOrThrow({ where: { id: old.id } })).status,
        (await prisma.invitation.findUniqueOrThrow({ where: { id: open.id } })).status,
      ],
    })
    const untouched = await state()

    expect(run('expire-stale-auth-records.ts')).toContain('Dry run only')
    expect(await state()).toEqual(untouched)

    run('expire-stale-auth-records.ts', ['--apply'])
    expect(await state()).toEqual({ tokens: [null, `${prefix}-fresh`], invitations: ['EXPIRED', 'PENDING'] })
  }, 120_000)

  it('the token hashing scripts hash a plaintext token once', async () => {
    const env = { ENCRYPTION_KEY: randomBytes(32).toString('hex') }
    const user = await person('tokens')
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    const plain = `astrid_mcp_${randomBytes(8).toString('hex')}`
    const mcp = await prisma.mCPToken.create({ data: { token: plain, userId: user.id, permissions: ['read'] } })
    const client = await prisma.oAuthClient.create({
      data: { clientId: `${prefix}-client`, clientSecret: 'x', name: prefix, userId: user.id },
    })
    const oauth = await prisma.oAuthToken.create({
      data: {
        accessToken: `astrid_${prefix}-access`, refreshToken: `astrid_${prefix}-refresh`,
        clientId: client.id, userId: user.id, expiresAt: new Date(Date.now() + AN_HOUR),
      },
    })
    const stored = async () => [
      (await prisma.mCPToken.findUniqueOrThrow({ where: { id: mcp.id } })).token,
      (await prisma.oAuthToken.findUniqueOrThrow({ where: { id: oauth.id } })).accessToken,
      (await prisma.oAuthToken.findUniqueOrThrow({ where: { id: oauth.id } })).refreshToken,
    ]
    const plaintext = await stored()
    const both = (...args: string[]) => {
      run('migrate-hash-mcp-tokens.ts', args, env)
      run('migrate-hash-oauth-tokens.ts', args, env)
    }

    both()
    expect(await stored()).toEqual(plaintext)
    both('--apply')
    expect(await stored()).toEqual(plaintext.map(value => hash(value!)))
    both('--apply')
    expect(await stored()).toEqual(plaintext.map(value => hash(value!)))
  }, 240_000)

  it('migrate-agent-email-domain renames agents at that exact domain, and no one else', async () => {
    const agent = (email: string, isAIAgent = true) => prisma.user.create({ data: buildUserCreate({ email, isAIAgent }) })
    const label = prefix.replace(/[^a-z0-9]/g, '')
    const [from, to] = [`${label}_old.test`, `${label}-new.test`]
    const rows = [
      await agent(`${prefix}-a@${from}`),
      await agent(`${prefix}-taken@${from}`),
      await agent(`${prefix}-taken@${to}`),
      await agent(`${prefix}-person@${from}`, false),
      // `_` matches any character in LIKE.
      await agent(`${prefix}-a@${label}xold.test`),
    ]
    const emails = () => Promise.all(rows.map(async ({ id }) =>
      (await prisma.user.findUniqueOrThrow({ where: { id } })).email))
    const before = await emails()

    run('migrate-agent-email-domain.ts', ['--from', from, '--to', to])
    expect(await emails()).toEqual(before)
    run('migrate-agent-email-domain.ts', ['--from', from, '--to', to, '--apply'])
    expect(await emails()).toEqual([`${prefix}-a@${to}`, ...before.slice(1)])
  }, 120_000)

  it('backfill-agent-scope-groups stamps agents\' connections, not people\'s', async () => {
    const agent = await person('scope-agent', { isAIAgent: true })
    const human = await person('scope-human')
    const connection = (userId: string, name: string) => prisma.oAuthClient.create({
      data: { clientId: `${prefix}-${name}`, clientSecret: 'x', name, userId, scopes: ['tasks:read'] },
    })
    const ids = [(await connection(agent.id, 'agents')).id, (await connection(human.id, 'persons')).id]
    const groups = () => Promise.all(ids.map(async id =>
      (await prisma.oAuthClient.findUniqueOrThrow({ where: { id } })).scopeGroup))

    expect(run('backfill-agent-scope-groups.ts')).toContain('DRY RUN')
    expect(await groups()).toEqual([null, null])
    run('backfill-agent-scope-groups.ts', ['--apply'])
    expect(await groups()).toEqual(['ai_agent', null])
    run('backfill-agent-scope-groups.ts', ['--apply', '--client', `${prefix}-persons`, '--group', 'readonly'])
    expect(await groups()).toEqual(['ai_agent', 'readonly'])
  }, 180_000)

  it('backfill-goal-links links the goals a project states, once', async () => {
    const owner = await person('goals')
    const project = await prisma.project.create({
      data: {
        name: prefix, color: '#000000', ownerId: owner.id,
        goalsAndGuardrails: { goals: [{ id: 'g1', statement: 'Ship it' }], guardrails: [] },
      },
    })
    const list = await prisma.taskList.create({
      data: buildListCreate(owner.id, { name: prefix, project: { connect: { id: project.id } } }),
    })
    const task = await prisma.task.create({ data: buildTaskCreate(owner.id, list.id, { title: `${prefix}-goal` }) })
    await prisma.comment.create({ data: { content: 'Done.\nGOAL: g1, g9', type: 'TEXT', taskId: task.id, authorId: owner.id } })
    const links = () => prisma.goalLink.findMany({
      where: { taskId: task.id }, select: { projectId: true, goalId: true, source: true, createdById: true },
    })

    run('backfill-goal-links.ts')
    expect(await links()).toEqual([])
    run('backfill-goal-links.ts', ['--apply'])
    const made = [{ projectId: project.id, goalId: 'g1', source: 'report', createdById: owner.id }]
    expect(await links()).toEqual(made)
    expect(run('backfill-goal-links.ts', ['--apply'])).toContain('created 0 links')
    expect(await links()).toEqual(made)
  }, 180_000)
})

describe('uitest-account (ADEV-1728)', () => {
  const runId = `adev1728-${process.pid}`

  it('makes a run of its own, prints only JSON, and deletes it again', async () => {
    const env = { UITEST_DATABASE_URL: requireSafeTestDatabaseUrl(), NEXTAUTH_SECRET: 'a-secret-for-this-test-only-123456' }
    const { cookie, fixtures } = JSON.parse(run('uitest-account.ts', ['--run', runId], env))
    expect(cookie).toBeTruthy()
    expect(await prisma.task.count({ where: { creatorId: fixtures.user.id } })).toBeGreaterThan(5)
    const repeating = await prisma.task.findUniqueOrThrow({ where: { id: fixtures.tasks.dailyRepeating.id } })
    expect(repeating.dueDateTime?.toISOString()).toBe(new Date(fixtures.tasks.dailyRepeating.dueDateTime).toISOString())

    run('uitest-account.ts', ['--delete-run', runId], env)
    expect(await prisma.user.findUnique({ where: { id: fixtures.user.id } })).toBeNull()
  }, 120_000)

  it('makes the shared account and its list on an empty database, and resets its tasks', async () => {
    const env = { UITEST_DATABASE_URL: requireSafeTestDatabaseUrl(), NEXTAUTH_SECRET: 'a-secret-for-this-test-only-123456' }
    await prisma.user.deleteMany({ where: { email: UITEST_ACCOUNT_EMAIL } })
    run('uitest-account.ts', ['--cookie'], env)
    run('uitest-account.ts', ['--cookie'], env)
    const { id } = await prisma.user.findUniqueOrThrow({ where: { email: UITEST_ACCOUNT_EMAIL } })
    expect(await prisma.taskList.count({ where: { ownerId: id } })).toBe(1)
    expect(await prisma.task.count({ where: { creatorId: id } })).toBe(UITEST_FIXTURE_TASKS.length)
    await prisma.user.delete({ where: { id } })
  }, 120_000)
})

describe('the fixall token rotation lock (ADEV-1728)', () => {
  let order: string[]
  beforeEach(() => { order = [] })

  it('runs one rotation at a time, and lets go of the lock when one fails', async () => {
    const { withScriptPrisma } = await import('@/scripts/lib/script-prisma')
    const { withRotationLock } = await import('@/scripts/lib/fixall-mcp-rotation')
    const rotate = (name: string, fail = false) => withScriptPrisma(({ db }) => withRotationLock(db, async () => {
      order.push(`${name} starts`)
      await new Promise(resolve => setTimeout(resolve, 300))
      order.push(`${name} ends`)
      if (fail) throw new Error(`${name} failed`)
      return name
    }), { url: requireSafeTestDatabaseUrl() })

    const results = await Promise.allSettled([rotate('one', true), rotate('two', true), rotate('three', true)])
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected', 'rejected'])
    expect(order).toHaveLength(6)
    for (let i = 0; i < 6; i += 2) {
      expect(order[i + 1]).toBe(order[i].replace('starts', 'ends'))
    }
    expect(await rotate('four')).toBe('four')
  })
})
