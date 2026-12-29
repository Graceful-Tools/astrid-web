/**
 * ADEV-1456: print the release the self-hosted upgrade test starts from.
 *
 * The documented tag when it is on GHCR, else the newest `v*` release that is, so a PR
 * that documents a version before its tag is cut can still go green. Stdout is the tag
 * alone; what was chosen and why goes to stderr.
 *
 *   node scripts/upgrade-start-tag.ts
 *
 * Plain `node`, which strips the types: self-host.yml runs it before `npm ci`.
 */
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  MANIFEST_ACCEPT,
  TOKEN_URL,
  documentedTag,
  manifestUrl,
  upgradeStartTag,
} from "./lib/image-tag-published.ts"

async function main(): Promise<void> {
  const documented = documentedTag(
    readFileSync(join(process.cwd(), "docs/deployment/SELF_HOSTING.md"), "utf8")
  )
  if (!documented) throw new Error("No IMAGE_TAG=<x.y.z> line found in docs/deployment/SELF_HOSTING.md")

  const tokenResponse = await fetch(TOKEN_URL)
  if (!tokenResponse.ok) throw new Error(`GHCR token request answered ${tokenResponse.status}`)
  const { token } = (await tokenResponse.json()) as { token?: string }
  if (!token) throw new Error("GHCR token response carried no token")

  const start = await upgradeStartTag(
    documented,
    // The remote's tags: a CI checkout is shallow and has none of its own.
    () => execFileSync("git", ["ls-remote", "--tags", "--refs", "origin", "v*"], { encoding: "utf8" }),
    async tag =>
      (await fetch(manifestUrl(tag), {
        headers: { Authorization: `Bearer ${token}`, Accept: MANIFEST_ACCEPT },
      })).status
  )
  console.error(
    start === documented
      ? `Upgrading from ${start}, the documented release`
      : `Upgrading from ${start}, the newest published release: the documented ${documented} is not on GHCR yet`
  )
  console.log(start)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
