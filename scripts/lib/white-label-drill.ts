/**
 * The pure half of the white label drill (ADEV-1373): the people it creates and the SQL that
 * creates them. No API makes a first account without a browser, so this one step writes rows.
 * It names only columns that 1.4.0 and later both have, because it runs on the OLD release.
 */
import { createHash, randomBytes } from 'node:crypto'

export interface DrillPerson {
  key: 'ada' | 'ben'
  id: string
  name: string
  email: string
  clientId: string
  clientSecret: string
}

/** What a person's own tool holds. Kept small: scopes both releases accept. */
export const DRILL_SCOPES = [
  'tasks:read', 'tasks:write', 'lists:read', 'lists:write', 'lists:manage_members',
  'comments:read', 'comments:write', 'user:read', 'user:write',
] as const

export function newDrillPeople(run = randomBytes(6).toString('hex')): DrillPerson[] {
  return (['ada', 'ben'] as const).map(key => ({
    key,
    id: `drill-${run}-${key}`,
    name: `Drill ${key[0].toUpperCase()}${key.slice(1)}`,
    email: `drill-${run}-${key}@example.com`,
    clientId: `astrid_client_${randomBytes(16).toString('hex')}`,
    clientSecret: randomBytes(32).toString('hex'),
  }))
}

const quote = (value: string) => `'${value.replace(/'/g, "''")}'`

/** Secrets are stored hashed, exactly as lib/oauth/oauth-token-manager.ts `hashClientSecret` does. */
export function peopleSql(people: readonly DrillPerson[]): string {
  const scopes = `ARRAY[${DRILL_SCOPES.map(quote).join(', ')}]`
  return [
    'BEGIN;',
    ...people.flatMap(p => [
      `INSERT INTO "User" ("id", "name", "email", "emailVerified", "updatedAt") VALUES (${[p.id, p.name, p.email].map(quote).join(', ')}, now(), now());`,
      `INSERT INTO "OAuthClient" ("id", "clientId", "clientSecret", "name", "userId", "grantTypes", "scopes", "updatedAt") VALUES (${[
        `${p.id}-client`, p.clientId, createHash('sha256').update(p.clientSecret).digest('hex'), `${p.name}'s tool`, p.id,
      ].map(quote).join(', ')}, ARRAY['client_credentials'], ${scopes}, now());`,
    ]),
    'COMMIT;',
    '',
  ].join('\n')
}
