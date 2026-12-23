/**
 * Write packages/astrid-design/tokens.client.json: the groups of tokens.resolved.json that client
 * code reads as numbers (ADEV-1088). A bundler ships a JSON module whole, so one duration read
 * from tokens.resolved.json put every theme's colours in every route's first load.
 *
 * scripts/sync-design-tokens.sh runs this after it copies the tokens. Never edit the output;
 * tests/styles/client-tokens-adev-1088.test.ts holds it to the source.
 */
import { readFileSync, writeFileSync } from 'node:fs'

const GROUPS = ['gesture', 'layout', 'motion', 'size', 'state', 'timing']
const pkg = new URL('../packages/astrid-design/', import.meta.url)
const resolved = JSON.parse(readFileSync(new URL('tokens.resolved.json', pkg), 'utf8'))
const client = Object.fromEntries(GROUPS.map((group) => [group, resolved[group]]))
writeFileSync(new URL('tokens.client.json', pkg), JSON.stringify(client, null, 2) + '\n')
