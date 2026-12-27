/**
 * Start the npm publish workflows the ship bot's own merges cannot (ADEV-1312).
 *
 * The publish workflows run on a push to `main`, and GitHub starts no workflow for a push made
 * with GITHUB_TOKEN, which is what the ship job merges with. A `workflow_dispatch` is the event
 * that token may start, so each ship tick asks what those pushes would have published.
 *
 * It compares `main` with npm rather than reading the PRs a tick landed, so a tick that dies
 * after merging leaves nothing behind that the next one does not find.
 */

export interface PublishedPackage {
  name: string
  dir: string
  /** The path the workflow's push trigger watches, without the glob. */
  watch: string
  workflow: string
  /** Each release is tagged `<tagPrefix><version>` by the workflow. */
  tagPrefix: string
  /** The workflow takes `version_bump`. Without it, a version npm has is never republished. */
  bumps: boolean
}

/** Pinned to the workflow files by tests/scripts/package-publish-adev-1312.test.ts. */
export const PUBLISHED_PACKAGES: PublishedPackage[] = [
  {
    name: '@gracefultools/astrid-sdk',
    dir: 'packages/astrid-sdk',
    watch: 'packages/astrid-sdk/src',
    workflow: 'publish-astrid-sdk.yml',
    tagPrefix: 'astrid-sdk-v',
    bumps: true,
  },
  {
    name: '@gracefultools/openclaw-astrid-channel',
    dir: 'packages/openclaw-astrid-channel',
    watch: 'packages/openclaw-astrid-channel',
    workflow: 'publish-openclaw-astrid-channel.yml',
    tagPrefix: 'openclaw-astrid-channel-v',
    bumps: false,
  },
]

interface Shell {
  /** Runs a command and returns its stdout; throws when it fails. */
  run: (command: string, args: string[]) => string
  log: (line: string) => void
  /** `origin/main` as this tick read it. */
  sha: string
  dryRun: boolean
}

/** Commits on `main` since `tag` that touch the watched path and do not say [skip-publish]. */
function unpublishedCommits(run: Shell['run'], pkg: PublishedPackage, tag: string, sha: string): number {
  return run('git', ['log', '--first-parent', '--format=%B%x00', `${tag}..${sha}`, '--', pkg.watch])
    .split('\0')
    .filter(message => message.trim() && !message.includes('[skip-publish]')).length
}

function startPublish(pkg: PublishedPackage, { run, log, sha, dryRun }: Shell): string | null {
  const version = (JSON.parse(run('git', ['show', `${sha}:${pkg.dir}/package.json`])) as { version: string }).version
  // Throws when the registry cannot answer, so an outage is never read as "not on npm".
  const npm = JSON.parse(run('npm', ['view', pkg.name, 'versions', 'dist-tags', '--json'])) as {
    versions: string | string[]
    'dist-tags': { latest: string }
  }
  const latest = npm['dist-tags'].latest
  const onNpm = [npm.versions].flat().includes(version)
  if (onNpm && !pkg.bumps) return null
  if (unpublishedCommits(run, pkg, `${pkg.tagPrefix}${latest}`, sha) === 0) return null

  if (onNpm && version !== latest) {
    log(`  ${pkg.name}: not publishing yet — main says ${version}, npm has ${latest}; its version bump PR lands first`)
    return null
  }

  const runs = JSON.parse(
    run('gh', ['run', 'list', `--workflow=${pkg.workflow}`, '--limit', '20', '--json', 'status,headSha']),
  ) as Array<{ status: string; headSha: string }>
  // One attempt per commit: a publish that fails must not start again on every tick.
  if (runs.some(r => r.status !== 'completed' || r.headSha === sha)) {
    log(`  ${pkg.name}: not publishing — ${pkg.workflow} is running, or already ran for this commit`)
    return null
  }

  const label = onNpm ? `${pkg.name} (patch after ${version})` : `${pkg.name} ${version}`
  if (dryRun) {
    log(`  would publish ${label}`)
    return label
  }
  run('gh', ['workflow', 'run', pkg.workflow, '--ref', 'main',
    ...(pkg.bumps ? ['-f', `version_bump=${onNpm ? 'patch' : 'none'}`] : [])])
  log(`  publishing ${label}: started ${pkg.workflow}`)
  return label
}

/** Starts what is unpublished and returns its labels. Best effort: a failure never stops the tick. */
export function startPackagePublishes(shell: Shell): string[] {
  return PUBLISHED_PACKAGES.flatMap(pkg => {
    try {
      return startPublish(pkg, shell) ?? []
    } catch (error) {
      shell.log(`  ⚠️  ${pkg.name}: publish check failed: ${(error as Error).message.split('\n')[0]}`)
      return []
    }
  })
}
