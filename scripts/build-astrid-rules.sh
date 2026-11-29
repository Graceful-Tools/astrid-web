#!/usr/bin/env bash
# Rebuild packages/astrid-rules/ — astrid-core's rules door as WebAssembly — at a pinned revision.
#
#   scripts/build-astrid-rules.sh                 # rebuild at the revision in REVISION
#   scripts/build-astrid-rules.sh --rev <sha>     # move the pin, then rebuild
#   scripts/build-astrid-rules.sh --core <dir>    # build from this checkout or worktree (default ../astrid-core)
#
# The same discipline as astrid-ios's core/Cargo.toml pin: the web runs exactly the revision
# recorded in packages/astrid-rules/REVISION, and moving it is a deliberate, reviewable commit
# that changes REVISION and the built files together. The build is committed (Vercel has no Rust
# toolchain), so nothing here runs during `npm run build`.
#
# What lands in packages/astrid-rules/:
#   REVISION                  the astrid-core commit the files were built from
#   node/                     wasm-bindgen's Node package: runJson(string) -> string
#   web/                      wasm-bindgen's browser package (ES module glue + the .wasm), the
#                             smaller build that answers only the rules web's client calls
#                             (AWTD-1586; astrid-core docs/BROWSER_DOOR.md). lib/core-rules/browser.ts
#                             imports it after first paint; the glue's `new URL(…wasm,
#                             import.meta.url)` makes the bundler emit the .wasm as a hashed asset.
#   fixtures/permissions.json the contract fixtures at that revision, for the parity tests
#   fixtures/search.json      (tests/lib/core-rules-*-parity.test.ts)
#   fixtures/smart.json
#   fixtures/repeating.json
#   fixtures/markdown.json
#   fixtures/board.json
#   fixtures/statuses.json
#   fixtures/filters.json, my-tasks.json, manual-order.json, reminders.json
#   fixtures/waiting.json     (core-owned: generated in astrid-core, not exported from web)
#   fixtures/sidebar-projects.json (core-owned, D70; tests/lib/sidebar-projects-contract-adev-14.test.ts)
#                             (exists in astrid-core from 886817e7; a rebuild at an older pin fails here)
#   fixtures/orchestration.json  (core-owned, D71; orchestration policy, AWTD-1693; in core from f2cd4e5c)
#   fixtures/results.json     (core-owned, D74; the Pending results lane, ADEV-274; in core from 855d086)
#   fixtures/tradeoff.json    (core-owned, D72/D73/D75; trade-off policy, ADEV-273; in core from 7bc3e219)
#   fixtures/hand-back.json   (core-owned, ADEV-399; Reply, Reassign & Ready target; tests/lib/core-rules-hand-back-adev-408.test.ts)
#   fixtures/agents-connections.json (core-owned, ADEV-441; Agents & Connections rules; tests/lib/core-rules-agents-connections-adev-441.test.ts)
#   fixtures/decisions.json  (tests/lib/core-rules-decisions-parity.test.ts, AWTD-1626)
#   brand/schema.json         the brand profile schema (tests/brands/core-brand-schema-awtd-1589.test.ts)
#
# The browser build is ~187 KB brotli (Jon accepted that size on 2026-11-17, task 4d05306d), and
# it is never on the first-load path: nothing imports it until the page has painted.
#
# Needs: git, Rust (rustup), and the wasm-bindgen CLI version astrid-core's Cargo.lock pins —
# its build-wasm.sh says which and how to install it.
set -euo pipefail

web="$(cd "$(dirname "$0")/.." && pwd)"
pkg="$web/packages/astrid-rules"
core="$web/../astrid-core"
rev=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --rev) rev="$2"; shift 2 ;;
    --core) core="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

[[ -n "$rev" ]] || rev="$(tr -d '[:space:]' <"$pkg/REVISION")"
# `git rev-parse` rather than a test for a .git directory: in a worktree, .git is a file.
git -C "$core" rev-parse --git-dir >/dev/null 2>&1 || { echo "no astrid-core checkout at $core (pass --core)" >&2; exit 1; }
export PATH="$HOME/.cargo/bin:$PATH"

git -C "$core" fetch --quiet origin || true
rev="$(git -C "$core" rev-parse --verify "$rev^{commit}")"

# Only a commit on astrid-core's main. ADEV-458: web pinned a commit from an open core PR, and
# core's `check-pins` failed every core PR on that row until the PR merged; `consumers-follow-pins`
# could not fix it either, since it moves rows only along main. Merge the core PR first.
if ! git -C "$core" merge-base --is-ancestor "$rev" origin/main 2>/dev/null; then
  echo "astrid-core $rev is not on origin/main. Pin only a merged commit: merge the core PR, then re-pin." >&2
  exit 1
fi

# A throwaway worktree, so the build is of exactly that commit whatever the checkout has on it.
tree="$(mktemp -d)/astrid-core"
out="$(mktemp -d)"
cleanup() { git -C "$core" worktree remove --force "$tree" >/dev/null 2>&1 || true; rm -rf "$out"; }
trap cleanup EXIT
git -C "$core" worktree add --quiet --detach "$tree" "$rev"

# Reuse the checkout's target directory: a cold build of the dependency graph is most of the time.
CARGO_TARGET_DIR="$core/target" "$tree/scripts/build-wasm.sh" "$out"

rm -rf "$pkg/node" "$pkg/web" "$pkg/fixtures"
mkdir -p "$pkg/fixtures"
cp -R "$out/node" "$pkg/node"
cp -R "$out/web" "$pkg/web"
# The glue is CommonJS; say so, so a "type": "module" anywhere above it cannot change how it loads.
printf '{ "type": "commonjs" }\n' >"$pkg/node/package.json"
for fixture in permissions search smart repeating markdown board statuses filters my-tasks manual-order reminders waiting decisions sidebar-projects orchestration results tradeoff hand-back agents-connections; do
  cp "$tree/contracts/fixtures/$fixture.json" "$pkg/fixtures/$fixture.json"
done
# The brand profile schema at that revision: tests/brands/core-brand-schema-awtd-1589.test.ts
# holds web's profiles and env keys to it (AWTD-1589).
mkdir -p "$pkg/brand"
cp "$tree/brand/schema.json" "$pkg/brand/schema.json"
printf '%s\n' "$rev" >"$pkg/REVISION"

echo "packages/astrid-rules at astrid-core $rev"
