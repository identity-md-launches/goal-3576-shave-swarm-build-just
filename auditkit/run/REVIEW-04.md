# auditkit run — review ledger, kit-repair-04

Target: `run` of batch kit-repair-04. Baseline: `c110997affec351959a950f41cb68ff7f0a59adf`,
file `auditkit/run/run.mjs` (line numbers below are baseline lines). Built on landed
`inventory` (daebf83) and `scan-safety` (4181076). Scope: `auditkit/run/**` only; Node.js 20+
standard library; no dependency or configuration edits. v1 interfaces kept (CLI options, exit
statuses 0/1/2, `run()` signature and result shape, default `--out` = `<cwd>/audit-out`, empty
stdout) except the corrections listed here.

**Tests do not certify security.** They exercise the cases named below on Linux; nothing here
claims multi-file transactional publication or safety between concurrent runs on one folder.

## Findings

| ID | Severity | Baseline | State |
|----|----------|----------|-------|
| run-002 | high | run.mjs:126 | fixed |
| run-003 | high | run.mjs:124 | fixed (mitigated for races, see limits) |
| run-004 / docs-runner-output-inside-target | medium | run.mjs:131-135 | fixed for nested output paths; mitigated for top-level (scan name-skip, see limits) |
| run-005 | low (docs) | auditkit/README.md | open — owned by target `docs` |
| run-006 | medium | run.mjs:142 | fixed |
| run-007 | low | run.mjs:40 | fixed |
| run-008 | low | run.mjs:47 | fixed |
| run-009 | low | run.mjs:128 | fixed |

(run-001 belongs to the scanner and is not handled here.)

### run-002 — unowned reserved files deleted even when a stage later fails (baseline :126)
- Observed (reproduced): `rm(inventory.json|findings.json|AUDIT-REPORT.md, {force:true})` ran
  before any stage. A user file of that name in `--out` was deleted; with `scan` ending 2 the
  previous complete outputs were gone (regression test "stage failure after inventory" failed
  on baseline: `AUDIT-REPORT.md` missing, `inventory.json` replaced).
- Expected: refuse unowned existing destinations with status 2 before any mutation; keep the
  previous complete outputs on failure.
- Change: ownership marker `<out>/.auditkit-run.json`, schema `auditkit-run-output@1`,
  `{"files": {"inventory.json": [sha256…], "findings.json": […], "AUDIT-REPORT.md": […]}}`.
  An existing reserved file is replaced only when it is a regular file and the marker (itself a
  regular, non-link, valid file) lists its exact sha256. The file name alone never proves
  ownership: an absent, invalid, foreign-schema or non-matching marker → status 2, nothing
  written, no stage started. A hand-edited output is no longer owned and is refused.
  Stages write into a fresh `mkdtemp` folder `<out>/.auditkit-run-staging-XXXXXX`; ownership is
  re-checked after the stages; publication happens only after all three stages succeed; the
  staging folder is always removed; an output folder the run created is removed again if it is
  still empty.
- Recovery policy: publication is per-file `rename`. Before renaming, the marker is rewritten
  to list both the old and the new hash of every file; after the renames it is rewritten with
  only the new hashes. A run killed mid-publication therefore leaves a mix of old/new files that
  the marker still covers, so a plain re-run replaces them (tested by forging a two-hash marker).
  A staging folder left by a killed runner (SIGKILL, power loss) is not removed automatically;
  it is inside `--out`, skipped by both stages, and can be deleted by hand.
- Checks: regression-04 "unowned reserved files are refused" (each of the three names, with
  scan set to fail), "a marker file alone … does not prove ownership" (not-JSON, wrong schema,
  wrong hash), "stage failure after inventory preserves the previous complete outputs" (scan 2,
  report 2, scan writes nothing, report 5; then safe retry; then edited report refused),
  "a marker listing old and new hashes … still allows retry". Byte snapshots (sha256 of every
  file) are compared before/after.

### run-003 — output-directory links followed (baseline :124)
- Observed (reproduced): `mkdir(out, {recursive:true})` and the stages wrote through a linked
  `--out` or linked ancestor into the link target; `--out` equal to the audited root was
  accepted and the stages wrote into the target itself.
- Change: before any write, every component of the absolute `--out` path is `lstat`ed. A
  symbolic link is refused with 2 unless that component is the working directory or one of its
  ancestors (so a cwd reached through a system link such as macOS `/tmp` still works). Every
  existing component must be a folder. Reserved destinations that are links, folders or other
  non-regular files are refused. `--out` whose physical path equals the audited folder's
  `realpath` (directly, via `.`, or via a linked alias of the root) is refused.
- Checks: regression-04 "linked output folder, ancestor or destination file is refused"
  (linked out dir, path below a linked dir, `findings.json` linking outside, dangling link as
  out; link targets byte-identical afterwards, no stage started) and "--out equal to the audited
  root is refused".
- Limit: checks are not atomic with the writes; a concurrent attacker swapping components
  between check and rename is not covered (scan's own `O_NOFOLLOW` write and inventory's
  final-link refusal still apply inside staging).

### run-004 / docs-runner-output-inside-target — generated files audited (baseline :131-135)
- Observed (reproduced): with `--out <target>/generated`, a benign file named
  `-----BEGIN RSA PRIVATE KEY-----.txt` is listed in `generated/inventory.json`, and scan then
  reported a `secrets/` finding in `generated/inventory.json`; totals differed from an
  out-of-tree run.
- Change: when the physical output folder lies inside the audited folder, the runner passes
  `--skip ./<relative path>` (POSIX separators) to BOTH inventory and scan. That covers the
  published files and the staging folder.
- Checks: regression-04 "run-004 …": out-of-tree vs in-tree inventory totals and findings
  summary equal, equal again on a repeat in-tree run, no `generated/` path in inventory or
  findings, the PEM-named file is still inventoried; nested `build/reports` is skipped while a
  same-named `lib/reports` is still inventoried and scanned. "default output is <cwd>/audit-out
  …" compares repeat-run totals for the default in-tree output.
- Limit (open, owned by scan): scan normalises `./generated` to the single name `generated`,
  which it treats as a folder name skipped anywhere. For a top-level output folder, scan
  therefore also skips any nested folder of the same name (inventory does not). Exact for
  nested output paths (`a/b`). Fixing this needs a scan-side exact-path skip form.

### run-005 — README (open, target `docs`)
`auditkit/README.md` is outside this target's scope. Facts for the docs target: default output
stays `<cwd>/audit-out` and stdout stays empty; `--` ends options (`run.mjs -- -dir`); option
values may not be empty or begin with `-` when given as a separate argument; the output folder
may not be the audited folder or pass through links below the working directory; existing
`inventory.json`/`findings.json`/`AUDIT-REPORT.md` are replaced only when listed in
`.auditkit-run.json`; an output folder inside the target is skipped by both stages; on failure
or SIGINT/SIGTERM the previous outputs stay and the status is 2.

### run-006 — signals not forwarded (baseline :142)
- Observed (reproduced): SIGTERM to the runner killed it (default handler) while the stage kept
  running; nothing awaited it.
- Change: the CLI (`forwardSignals: true`; also available to `run()` callers) installs
  SIGINT/SIGTERM handlers for the duration of the run. The first signal is forwarded to the
  active stage; the runner waits for it to close, starts no further stage, publishes nothing,
  writes no marker, removes staging and ends with status 2. A second signal sends SIGKILL to
  the stage. Handlers are removed afterwards.
- Checks: regression-04 "run-006: SIGTERM/SIGINT …" with a controlled stage
  (`fixtures/stages/slow.mjs`) that writes a readiness file after installing its handlers; the
  test waits for it, signals the runner, then verifies the stage recorded the same signal, its
  pid is gone when the runner exits, the runner exited 2 (not by signal), only `inventory` ran
  before it, and previous outputs plus marker are byte-identical.

### run-007 — empty/missing option values (baseline :40)
- Observed: `--skip=` passed an empty skip to the stages after the output folder was created;
  `--out --skip x` took `--skip` as the output folder.
- Change: empty values (`--out=`, `--skip ''`, `--fail-on=`) and a separate value starting with
  `-` (other than `-`) are usage errors (2) before any write; `run()` validates `out`/`skip` too.
- Checks: run.test.mjs `parseArgs`; regression-04 "run-007" (folder contents unchanged).

### run-008 — `--` before a dash-prefixed root (baseline :47)
- Observed: `--` was rejected as an unknown option.
- Change: `--` ends option parsing; the rest are positional. Stages always receive the absolute
  root, so a dash-prefixed name is never seen as an option by them.
- Checks: regression-04 "run-008" with real stages; run.test.mjs `parseArgs`.

### run-009 — misleading diagnostic (baseline :128)
- Observed: a folder named `findings.json` in `--out` produced
  "cannot create output folder …: EISDIR" from the `rm` call.
- Change: diagnostics name the blocking path: "output file …/findings.json is a folder",
  "output folder … exists and is not a folder", "… cannot be created: <component> exists and is
  not a folder"; `mkdir` errors keep their own message.
- Checks: regression-04 "run-009".

## Real-stage coverage (no stubs)
regression-04: clean project → 0 with no `--fail-on` and each of high/medium/low/info; flawed
project → 1 exactly at the thresholds its own findings summary reaches, report completed and
non-empty on 1; missing dir, file as dir, bad severity, no args, extra arg → 2 with nothing
written; paths containing spaces; stdout empty in every case; default `<cwd>/audit-out`.
Substitute stages are used only for lifecycle/failure injection.

## Checks run
- `node auditkit/run/check-04.mjs` → exit 0 (run.test.mjs 14/14, regression-04 16/16, ledger IDs).
- Baseline reproduction: regression-04 run with `AUDITKIT_RUN_UNDER_TEST` pointing at the
  baseline `run.mjs` (in a disposable copy of the kit under test/scratch) → 4 pass / 12 fail:
  every run-002, -003, -004, -006, -007, -008, -009 test fails; the four real-stage sanity tests
  pass on both.
- Node v24.21.0, Linux. Children get a minimal environment (PATH, TMPDIR/TMP/TEMP set to an
  absolute writable folder under test/scratch), bounded by timeouts; failures propagate to the
  exit status.

## Unverified / limits
- Windows and macOS behaviour (link semantics, signals) not tested.
- No concurrent-run safety: two runs on one `--out` may race on the marker.
- Publication is not a multi-file transaction (see run-002 recovery policy).
- SIGKILL of the runner leaves a staging folder behind.
