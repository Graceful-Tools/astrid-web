import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

// d24d236b: canvas has no prebuilt binary for Windows ARM64, and building it needs an ARM64
// GTK/cairo. As a devDependency its failed build fails `npm ci`, which has already removed
// node_modules, so bootstrap-agent-machine.ps1 left a Windows ARM64 worker with no
// dependencies at all. Only scripts/generate-placeholder-images.js uses it. As an
// optionalDependency npm skips a failed build and carries on.
const root = join(__dirname, '..', '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))

describe('d24d236b: canvas must not fail npm ci on Windows ARM64', () => {
  it('is an optionalDependency, not a devDependency', () => {
    expect(pkg.devDependencies?.canvas).toBeUndefined()
    expect(pkg.dependencies?.canvas).toBeUndefined()
    expect(pkg.optionalDependencies?.canvas).toBeDefined()
  })

  it('the lockfile agrees, so npm ci tolerates its failed build', () => {
    const entry = lock.packages['node_modules/canvas']
    expect(entry).toBeDefined()
    expect(entry.optional || entry.devOptional).toBe(true)
    expect(lock.packages[''].optionalDependencies?.canvas).toBeDefined()
  })
})
