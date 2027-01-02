import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { withScriptPrisma, type ScriptDatabase } from './lib/script-prisma'
import { mintSessionToken, sessionStorageState } from '../e2e/utils/minted-session'

function requireEnvironment(name: 'TEST_DATABASE_URL' | 'NEXTAUTH_SECRET'): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(`${name} is required to provision authenticated E2E state`)
  }
  return value
}

const databaseUrl = requireEnvironment('TEST_DATABASE_URL')
const secret = requireEnvironment('NEXTAUTH_SECRET')
const baseURL = process.env.PLAYWRIGHT_TEST_BASE_URL || 'http://localhost:3000'
const parsedUrl = new URL(databaseUrl)
const databaseName = parsedUrl.pathname.slice(1).toLowerCase()
if (
  !['localhost', '127.0.0.1', '::1'].includes(parsedUrl.hostname) ||
  !databaseName.includes('test')
) {
  throw new Error(
    'TEST_DATABASE_URL must point to a localhost database whose name contains "test"'
  )
}

process.env.DATABASE_URL = databaseUrl
process.env.DATABASE_URL_DIRECT = databaseUrl

const authDirectory = path.resolve('.auth')

// A NextAuth JWT, not a database Session row: the web UI only reads the JWT,
// so a Session-row cookie left the browser signed out (AWTD-1039).
async function writeState(fileName: string, user: Parameters<typeof mintSessionToken>[0]) {
  const token = await mintSessionToken(user, secret)
  await writeFile(
    path.join(authDirectory, fileName),
    JSON.stringify(sessionStorageState(token, baseURL), null, 2)
  )
}

async function main({ models }: ScriptDatabase) {
  await mkdir(authDirectory, { recursive: true })

  // Verified, as most accounts are: one that is not is invited, never added, by its address (ADEV-1626).
  const active = { isActive: true, emailVerified: new Date() }
  const account = (email: string, name: string) => models.User.upsert({
    conflictOn: ['email'],
    update: { name, ...active },
    create: { email, name, ...active },
  })
  const owner = await account('playwright-owner@example.test', 'Playwright Owner')
  const outsider = await account('playwright-outsider@example.test', 'Playwright Outsider')
  // A third seat, so a sharing journey can hold an editor and a read-only
  // viewer at once (AWTD-1405).
  const viewer = await account('playwright-viewer@example.test', 'Playwright Viewer')
  // Someone in the owner's project who is on none of its lists by name (ADEV-1526).
  const projectMember = await account('playwright-project-member@example.test', 'Playwright Project Member')
  const include = (featureFlagId: string, userId: string) => models.FeatureFlagTarget.upsert({
    conflictOn: ['featureFlagId', 'userId'],
    update: { treatment: 'INCLUDE' },
    create: { featureFlagId, userId, treatment: 'INCLUDE' },
  })

  // The board specs need Project Mode (AWTD-1338): /api/v1/projects/from-list
  // answers 403 "not enabled for this account" without it. The flag row exists
  // after `prisma migrate deploy`; the owner and the project member are INCLUDEd
  // rather than rolling it out to everyone, so the outsider still sees the account default.
  const projectMode = await models.FeatureFlag.first({ key: 'project_mode' })
  for (const { id: userId } of projectMode ? [owner, projectMember] : []) await include(projectMode!.id, userId)

  // These two rows are seeded OFF, which ignores targets, so their mode changes too.
  const offerTo = async (key: string, users: Array<{ id: string }>) => {
    const flag = await models.FeatureFlag.first({ key })
    if (!flag) return
    await models.FeatureFlag.where({ id: flag.id }).updateAndCount({ rolloutMode: 'SELECTED_USERS' })
    for (const { id: userId } of users) await include(flag.id, userId)
  }
  // e2e/messages-own-computer.spec.ts needs its choice offered to the owner (ADEV-1284).
  await offerTo('messages_own_computer', [owner])
  // e2e/surface-project-people.spec.ts: the two seats that have Project Mode, which it needs (ADEV-1582).
  await offerTo('project_members', [owner, projectMember])

  await Promise.all([
    writeState('user.json', owner),
    writeState('outsider.json', outsider),
    writeState('viewer.json', viewer),
    writeState('project-member.json', projectMember),
  ])
}

withScriptPrisma(main)
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
