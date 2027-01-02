# Recurring review: rule verification

Follow the protocol in `docs/RECURRING_REVIEWS.md` (lock, read-only, no invented numbers, dedupe,
summary, `RESULT:` line, complete). This file adds what is specific to this review.

## The question

**Do the shared rules (repeats, permissions, Waiting) hold for inputs nobody wrote a test for?**
That question only. `crates/astrid-rules` in astrid-core is pure (no clock, disk or network) and
every client runs it, so one verified rule covers web, iPhone, Mac, Windows and Android. Fixture and
example tests check the cases someone thought of; this review runs the property tests and bounded
proofs that explore the rest (ADEV-1252).

## Not in scope

- Whether the example and fixture tests are good, flaky or missing: the test suite audit.
- Dependency advisories in the Rust tree: production advisories covers the npm tree only; a Rust
  advisory is `cargo xtask check-deny`'s, run on every astrid-core push.
- Code-level security, architecture and contract drift in either repo: the deep review.
- Agent time lost to red CI or a slow gate: the workflow audit.
- Fixing a failing rule. A failure is filed as a finding (below); the fix is its own task.

## Commands

Run from the astrid-core checkout (`../astrid-core`, or `$ASTRID_CORE_DIR` on a runner), on a
detached `origin/main`. Record each output in Numbers.

**Run each line as its own call.** A cloud worker is refused a `cd` joined to a `git` command, and
anything with `; echo` after it. The `cd` carries over to the next call. Run `cd` back to your
astrid-web checkout before you use its scripts.

```bash
cd ../astrid-core
git fetch origin main
git checkout --detach origin/main
```

Install Kani next if `cargo kani --version` fails. Both commands work on a cloud runner:

```bash
cargo install --locked kani-verifier
cargo kani setup
```

Then run the rules:

```bash
cargo xtask verify-rules
```

Read the exit code from the tool result: a failed call shows `Exit code N`, and a call that shows
none exited `0`. Don't pipe the command, because a pipe loses the exit code.

`cargo xtask verify-rules [--cases N] [--seed N] [--skip-kani]` runs `crates/astrid-rules/tests/properties.rs`
at 10,000 cases per property, then the Kani proofs. It first prints
`verify-rules: <n> cases per property, seed <seed> (replay: cargo xtask verify-rules --seed <seed> --cases <n>)`,
then one line per property:

```
  PROPERTY waiting: settling twice changes nothing more: ok, 10000 cases, seed <seed>
```

and ends with a summary of `property tests (proptest)` and `bounded proofs (Kani)`, each `PASSED`,
`FAILED` or `NOT RUN`. Record the seed, the case count, how many properties ran (count the `PROPERTY` lines
in this run's output), and the verdict of each tool.

| Exit | Meaning | Do |
|---|---|---|
| `0` | Every property held and every proof passed | Summarise. |
| `1` | A property or proof failed | A finding: see below. |
| `2` | A tool could not run (Kani missing is the usual one) | **Never a pass.** Report ``could not measure: `<tool>` did not run: `<error>` ``, and say `RESULT: PARTIAL` if the properties did not run, otherwise name the missing tool in the summary. |
| other | The command itself failed (no Rust toolchain, build error) | ``could not measure: `cargo xtask verify-rules` failed with `<error>` ``, `RESULT: FAILED`. |

`--skip-kani` is only for when the Kani install fails. Then run `cargo xtask verify-rules --skip-kani`,
report the proofs as `could not measure` with the install error, and name the harness so a later run
on a machine with Kani fills the gap. A `--skip-kani` run is `RESULT: PARTIAL`.

**A failure is reproducible.** Re-run the printed replay command to confirm it, and copy the shrunk
input from the output into the finding. Never loosen a property to make a run pass.

### The second job: a rule changed this week with no property

Still in the astrid-core checkout, one call per line:

```bash
git log --since="7 days ago" --name-only --format='%h %s' origin/main -- crates/astrid-rules/src | sort -u
grep -n "^    fn \|^fn \|PROPERTY" crates/astrid-rules/tests/properties.rs | head -60
```

From the files that changed, name **one** rule (a function in `crates/astrid-rules/src`) that changed
this week and is not exercised by any property in `tests/properties.rs` or any proof in `mod proofs`.
Read the diff, not only the file list. If a change was a rename, comment or fixture-only edit, it
needs no property: say so in Not filed. If nothing changed, or every changed rule has a property,
say that plainly and file nothing.

## What to file

- **Cap:** 3 tasks per run.
- **Prefix:** `[verify]`.
- **Priority:** 3 for a failing property or proof on permissions (a role gaining access it should
  not have is a live security hole), 2 for a failing repeat or Waiting property, 1 for a missing
  property.
- **A failing property or proof:** one task per property, filed on the web board (core tasks live
  there), title states the fix (`[verify] [core] Repeat next occurrence is not later than the
  previous one for <input shape>`). Include the property name, seed and case count, the shrunk
  input, the replay command, and a done-when that repeats `cargo xtask verify-rules` green. The fix
  adds the shrunk case as a regression test in astrid-core (RED first), then the rule change.
  Never put the client re-pin on that task: it is its own task, Waiting on the core one
  (docs/FIXALL_WORKFLOW.md → *astrid-core is worked by web and iOS*).
- **A changed rule with no property:** one task, `[verify] [core] Add a property for <rule>`, naming
  the function, the commit that changed it, the invariant a property would state, and a done-when
  that shows the new property in the `verify-rules` output.
- A tool that could not run is reported in the summary and **filed nowhere**, unless the same tool
  was missing last run too: then file one `[verify] [core] Make <tool> available to the weekly run`.

## Done when

The summary's Numbers section shows `cargo xtask verify-rules` with its exit code, the seed, the
case count, the number of properties and each tool's verdict, compared with last week. Every failure
has an open `[verify]` task, filed this run or already open. The changed-rule check names one rule
or says none changed. The task is completed with a `RESULT:` line.
