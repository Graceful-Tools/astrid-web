/**
 * ADEV-1088: only lib/design/tokens.ts may import tokens.resolved.json. The bundler ships a JSON
 * module whole (~3 KiB gzipped, mostly theme colours), so a client module reads tokens.client.json.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { expect, it } from 'vitest'

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) return sources(path)
    return /\.tsx?$/.test(entry.name) ? [path] : []
  })
}

it('nothing but lib/design/tokens.ts imports the whole token file', () => {
  const importers = ['app', 'components', 'hooks', 'lib']
    .flatMap(sources)
    .filter((path) => /from\s+['"][^'"]*tokens\.resolved\.json['"]/.test(readFileSync(path, 'utf8')))
  expect(importers).toEqual(['lib/design/tokens.ts'])
})
