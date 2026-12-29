/**
 * ADEV-126: the documented image tag must exist on GHCR, not just agree across docs.
 * Offline: the network half is scripts/check-image-tag-published.ts.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import {
  documentedTag,
  failures,
  manifestUrl,
  releaseVersions,
  tagsToCheck,
  upgradeStartTag,
} from '../../scripts/lib/image-tag-published'

// LF-normalised: a Windows checkout with core.autocrlf has CRLF files, and the
// `on:` block regex below then matched nothing (ADEV-816, task ff990d64).
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

describe('ADEV-126 image-tag-published helpers', () => {
  it('reads the tag SELF_HOSTING.md documents', () => {
    expect(documentedTag(read('docs/deployment/SELF_HOSTING.md'))).toMatch(/^\d+\.\d+\.\d+$/)
    expect(documentedTag('nothing here')).toBeNull()
  })

  it('checks the app and the migrator', () => {
    expect(tagsToCheck('1.4.0')).toEqual(['1.4.0', '1.4.0-migrator'])
    expect(manifestUrl('1.4.0')).toBe(
      'https://ghcr.io/v2/graceful-tools/astrid-web/manifests/1.4.0'
    )
  })

  it('fails on anything other than 200', () => {
    expect(failures([{ tag: '1.4.0', status: 200 }, { tag: '1.4.0-migrator', status: 200 }])).toEqual([])
    const out = failures([{ tag: '1.4.0', status: 200 }, { tag: '1.4.0-migrator', status: 404 }])
    expect(out).toHaveLength(1)
    expect(out[0]).toContain('1.4.0-migrator')
    expect(failures([{ tag: 'x', status: 0 }])[0]).toContain('no response')
  })
})

describe('ADEV-1456 the release an upgrade starts from', () => {
  const remote = ['v1.3.0', 'v1.10.0', 'v1.9.0', 'v1.11.0-rc.1', 'v1.12.0']
    .map(tag => `abc123\trefs/tags/${tag}`)
    .join('\n')
  const registry = (...published: string[]) => async (tag: string) =>
    published.flatMap(tagsToCheck).includes(tag) ? 200 : 404

  it('orders releases by version and leaves pre-releases out', () => {
    expect(releaseVersions(remote)).toEqual(['1.12.0', '1.10.0', '1.9.0', '1.3.0'])
  })

  it('is the documented tag when that is published', async () => {
    expect(await upgradeStartTag('1.9.0', () => remote, registry('1.9.0', '1.10.0'))).toBe('1.9.0')
  })

  it('is the newest published release when the documented tag is not cut yet', async () => {
    expect(await upgradeStartTag('1.13.0', () => remote, registry('1.3.0', '1.9.0', '1.10.0'))).toBe('1.10.0')
  })

  it('skips a release whose migrator is missing', async () => {
    const statusOf = async (tag: string) => (tag === '1.12.0' ? 200 : registry('1.10.0')(tag))
    expect(await upgradeStartTag('1.13.0', () => remote, statusOf)).toBe('1.10.0')
  })

  it('fails when GHCR answers neither 200 nor 404, and when nothing is published', async () => {
    await expect(upgradeStartTag('1.13.0', () => remote, async () => 503)).rejects.toThrow('503')
    await expect(upgradeStartTag('1.13.0', () => remote, registry())).rejects.toThrow('1.13.0')
  })
})

describe('ADEV-126 workflows', () => {
  it('the scheduled check never runs on pull requests or pushes, so a tag-bump docs PR can merge first', () => {
    const on = /^on:\n((?:[ \t].*\n|\n)*)/m.exec(read('.github/workflows/image-tag-published.yml'))?.[1] ?? ''
    expect(on).toMatch(/schedule/)
    expect(on).not.toMatch(/pull_request|push/)
  })

  it('release-image.yml runs the check as a final job on tags', () => {
    const wf = read('.github/workflows/release-image.yml')
    expect(wf).toMatch(/published:[\s\S]*needs: \[merge, smoke\][\s\S]*check-image-tag-published\.ts/)
    // The version comes from a job the final job actually needs; a rename of
    // `merge` left `needs.publish.outputs.version` empty once already.
    const job = wf.slice(wf.indexOf('\n  published:'))
    expect(job).toContain('${{ needs.merge.outputs.version }}')
  })
})
