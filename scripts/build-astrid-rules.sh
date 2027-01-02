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
#   fixtures/selection.json   (core-owned, ADEV-696; bulk selection gestures and the skip plan;
#                             tests/lib/core-rules-selection-adev-705.test.ts)
#   fixtures/decisions.json (tests/lib/core-rules-decisions-parity.test.ts, AWTD-1626)
#   fixtures/list-settings.json (core-owned, ADEV-528; the list-settings layout and source offering;
#                             tests/lib/core-rules-list-settings-adev-536.test.ts)
#   fixtures/composer.json    (core-owned, ADEV-943; what the add-task composer shows and does on a
#                             surface; tests/lib/core-rules-composer-adev-950.test.ts)
#   fixtures/row-swipe.json   (core-owned, ADEV-1100; no task row offers a swipe, ADEV-1262;
#                             web has no caller, ADEV-1264)
#   fixtures/list-opening.json (core-owned, ADEV-1240; which view a chosen list opens in;
#                             tests/lib/core-rules-list-opening-adev-1240.test.ts)
#   fixtures/comment-attach-menu.json (core-owned, ADEV-755; the comment bar's attach menu entries;
#                             tests/lib/core-rules-comment-attach-menu-adev-757.test.ts)
#   fixtures/board-column-symbol.json (core-owned, ADEV-512; which symbol leads a board column's header;
#                             tests/lib/core-rules-board-column-symbol-adev-512.test.ts)
#   fixtures/board-rows.json  (core-owned, ADEV-1278; which lists a project shows and in what order;
#                             tests/lib/core-rules-board-rows-adev-1279.test.ts)
#   fixtures/astrid-reply.json (core-owned, ADEV-1292; whether a chat message is Astrid's to answer;
#                             tests/lib/core-rules-astrid-reply-adev-1296.test.ts)
#   fixtures/personal-agents.json (core-owned, ADEV-1376; a personal agent's name and who may give it
#                             work; tests/lib/core-rules-personal-agents-adev-1378.test.ts)
#   fixtures/project-people.json (core-owned, ADEV-1579; who may change a project's people, and who a
#                             list's roster names; tests/lib/core-rules-project-people-adev-1581.test.ts)
#   fixtures/live-updates.json (core-owned, ADEV-1673; when an unused page's live connection closes, and
#                             what it asks for on return; tests/lib/live-updates-contract-adev-1678.test.ts)
#   fixtures/mention-candidates.json (core-owned, ADEV-1041/ADEV-1690; who `@` offers. Not in the browser build:
#                             tests/lib/mention-people-contract-adev-1691.test.ts holds web's own function to it)
#   fixtures/filtered-line.json (core-owned, ADEV-1706; the "Filtered" line and what its Clear does;
#                             tests/lib/core-rules-filtered-line-adev-1707.test.ts)
#   fixtures/my-tasks-include-assigned.json (core-owned, ADEV-1731; My Tasks' "Assigned to me by others";
#                             tests/lib/my-tasks-include-assigned-adev-1741.test.ts)
#   fixtures/assigned-by-filter.json (core-owned, ADEV-1742; who gave a task, for "Assigned by";
#                             tests/lib/core-rules-assigned-by-adev-1747.test.ts)
#   board-state/*.svg     the board header's state symbols, one drawing for every client (core
#                             design/assets/board-state/, DS40/DS41); components/board-column-symbol.tsx
#                             draws them inline, and tests/components/board-header-ios-art-adev-497.test.tsx
#                             holds it to these files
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

# A pin must be a commit of core's main, as core's `check-pins` requires (ADEV-466). Web #1106
# pinned a commit that lived only on an unmerged core branch, and core's CI went red.
if ! git -C "$core" merge-base --is-ancestor "$rev" origin/main 2>/dev/null; then
  echo "refusing to pin $rev: it is not on astrid-core origin/main (merge the core PR first, then pin the merge commit)" >&2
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
for fixture in permissions search smart repeating markdown board statuses filters my-tasks manual-order reminders waiting decisions sidebar-projects recently-completed-picks orchestration results tradeoff hand-back agents-connections board-column-symbol list-settings selection comment-attach-menu composer surface-header empty-state row-swipe list-opening board-rows astrid-reply personal-agents project-people live-updates mention-candidates filtered-line my-tasks-include-assigned assigned-by-filter; do
  cp "$tree/contracts/fixtures/$fixture.json" "$pkg/fixtures/$fixture.json"
done
# The board header's shared art at that revision (ADEV-512): the component inlines it, and a test
# holds the inline drawing to these files.
rm -rf "$pkg/board-state"
mkdir -p "$pkg/board-state"
cp "$tree"/design/assets/board-state/board-state-*.svg "$pkg/board-state/"
# The brand profile schema at that revision: tests/brands/core-brand-schema-awtd-1589.test.ts
# holds web's profiles and env keys to it (AWTD-1589).
mkdir -p "$pkg/brand"
cp "$tree/brand/schema.json" "$pkg/brand/schema.json"
printf '%s\n' "$rev" >"$pkg/REVISION"

echo "packages/astrid-rules at astrid-core $rev"
