/**
 * Print a 1-hour GitHub token for the Astrid Agent Coder app (ADEV-563). Stdout is the token and
 * nothing else, so a loop can do `GH_TOKEN=$(npx tsx scripts/agent-gh-token.ts)`.
 *
 *   npx tsx scripts/agent-gh-token.ts [--repos astrid-web,astrid-core] [--check]
 *   npx tsx scripts/agent-gh-token.ts --git-credential get    # git credential helper protocol
 *
 * The key is read from the OS keystore and never printed:
 *   macOS   Keychain          service astrid-agent-coder-key
 *   Windows Credential Manager (use agent-gh-token.ps1)
 *   other   $ASTRID_AGENT_CODER_KEY_FILE (a path), for Linux workers
 * The app id comes from $CODER_APP_ID, or the keychain item `astrid-agent-coder-app-id`.
 * `--check` mints, says "ok" and prints no token.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mintInstallationToken, normalizeKeychainKey, parseRepoList } from './lib/agent-gh-token'

function keychain(service: string): string | undefined {
  try {
    return execFileSync('security', ['find-generic-password', '-s', service, '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return undefined
  }
}

function readSecrets(): { appId: string; key: string } {
  const keyFile = process.env.ASTRID_AGENT_CODER_KEY_FILE
  // ASTRID_AGENT_CODER_KEY is set only on this process's own environment, by the .ps1 twin after it
  // reads Credential Manager. Never export it into a loop's environment.
  const rawKey = process.env.ASTRID_AGENT_CODER_KEY
    ?? (keyFile ? readFileSync(keyFile, 'utf8') : keychain('astrid-agent-coder-key'))
  const appId = process.env.CODER_APP_ID || keychain('astrid-agent-coder-app-id')
  if (!rawKey) throw new Error('no coder key: store it with scripts/bootstrap-agent-machine.sh')
  if (!appId) throw new Error('no coder app id: set CODER_APP_ID or store astrid-agent-coder-app-id')
  // A keychain value may come back as hex, or have been stored with literal \n sequences.
  const key = normalizeKeychainKey(rawKey)
  return { appId, key }
}

async function main() {
  const args = process.argv.slice(2)
  const flag = (name: string) => {
    const i = args.indexOf(name)
    return i >= 0 ? args[i + 1] : undefined
  }
  // git credential helper: answer `get` only; `store` and `erase` are no-ops.
  const gitOp = flag('--git-credential')
  if (gitOp && gitOp !== 'get') return
  const { appId, key } = readSecrets()
  const token = await mintInstallationToken({
    appId,
    privateKey: key,
    repos: parseRepoList(flag('--repos') ?? process.env.ASTRID_AGENT_GH_REPOS),
  })
  if (gitOp) {
    process.stdout.write(`username=x-access-token\npassword=${token}\n`)
  } else if (args.includes('--check')) {
    console.log('ok: minted a coder-app token (not printed)')
  } else {
    process.stdout.write(`${token}\n`)
  }
}

main().catch((e: Error) => {
  console.error(`agent-gh-token: ${e.message}`)
  process.exit(1)
})
