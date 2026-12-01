# Scan safety review ledger (target scan-safety, batch kit-repair-04)

Baseline: `c110997affec351959a950f41cb68ff7f0a59adf` (`auditkit/scan/scan.mjs`). Built on trunk
`7f02461` with the scan-core repairs (scan-001..004, 006, 009..011) preserved unchanged.

| ID | Severity | Baseline location | Observed behavior | Expected behavior | Change | Checks | State |
|---|---|---|---|---|---|---|---|
| rules-secrets-01 | High | `scan.mjs:111` (trunk `:182`) | Each finding's `excerpt` was the raw trimmed line, so a detected password, API key, token, hex key, PEM header line or URL credential was copied verbatim into JSON (and from there into the Markdown report). Reproduced: with the trunk scanner the check fails on its first case with `marker leaked`. | Before any finding from a line is emitted, test every loaded `secrets/*` rule on the original line. If any matches, the excerpt of every finding on that line is `[REDACTED]`, even when the secrets finding itself is suppressed. | Scanner masks the whole excerpt for all findings on such lines; rule, path, line, severity, title and advice are unchanged. | `check-safety-04.mjs` case 1: six built-in secret rules with random nonfunctional markers, overlapping `web/eval` plus secret, a suppressed `secrets/hardcoded-password` beside `web/eval`, and a control line. Markers absent from stdout and `--out` JSON. | Fixed (mitigated for secrets the rules recognise; see limitations) |
| scan-005 | High | `scan.mjs:93-103` (trunk `:164`) | `readFile` loaded any regular file whole, whatever its size. Measured: a 60 MB file raised trunk RSS to about 176 MB and took 2.6 s. A file that grows during the scan was unbounded too. | Read at most 2,097,152 bytes. If a file is larger, or grows past the cap while it is read, skip it and say so. | `readBounded` reads at most cap+1 bytes through one `O_NOFOLLOW` handle into a fixed buffer. If more than the cap arrives, the file is recorded as `oversized` and never decoded. On the same input RSS was about 61 MB and the run took 0.1 s. | Exactly 2 MiB is scanned (match on its last line). 2 MiB + 1 is skipped as `oversized`. | Fixed (the growing-file bound was verified by code review; no deterministic growth test) |
| scan-007 | Medium | `scan.mjs:93-103` | NUL/binary files, invalid UTF-8 files and files with no applicable rules were dropped silently (`continue`). Output could not tell a clean result from an unscanned file. | Record every omission in additive `coverage`. Set `complete=false` when regular content is omitted. Warn on stderr. | Added `coverage:{complete,filesScanned,rulesLoaded,skipped:[{path,reason,line?}]}`. Reasons: `oversized`, `binary`, `invalid-utf8`, `long-line` (with `line`), `no-applicable-rules`. The CLI prints one warning line when `complete` is false. | NUL, invalid bytes (`C3 28`), no-applicable-rules, warning text, and `--fail-on info` exit 0 when the only problems are omissions. | Fixed |
| rules-solidity-quadratic-regex-long-lines | Medium | `scan.mjs:111` (all rules ran on lines of any length) | Baseline solidity patterns are super-linear on repeated prefixes. One `.test()` at 16k characters took 37.6 ms for `require(` (tx-origin-auth), 40.6 ms for `a.approve(` and 35.7 ms for `a.send(`. Extrapolated to a 2 MiB line, that is hours. The rules landed on trunk measured 0.3 ms or less on the same inputs. | No regex, including the ignore-directive parser, sees a line longer than 4,096 UTF-16 code units. Later short lines are still scanned. | Long lines are recorded as `long-line` with their line number, and `complete=false`. A standalone ignore directive on a long previous line is not honored. | Lines of 4,096 and 4,097 characters, and a match after the skipped line. Timed child scan (30 s limit) of 400k-character lines repeating `require(`, `a.delegatecall{`, `keccak256(`, `a.send(`, `a.approve(`, `function init() ` and `keccak256(abi.encodePacked(`: about 75 ms here, 7 visible omissions, and the following short-line matches found. | Mitigated: a cap, not proof that the regexes run in linear time |
| scan-out-symlink | Medium | `scan.mjs:221` (`writeFile(options.out)`) | `--out` followed a final symbolic link and overwrote its target. | Refuse a final symlink with status 2. | `lstat` refuses links. The file is then opened with `O_WRONLY\|O_CREAT\|O_TRUNC\|O_NOFOLLOW`, so a link swapped in after the `lstat` fails at open. Parent-directory symlinks are still allowed, as scan-009 requires. | A link to an existing file leaves the target unchanged. A dangling link creates nothing. | Fixed |
| io-status | Info | `scan.mjs:229-235` | I/O errors exit 2. | Unchanged. | No change. Omissions never change the 0/1 threshold result. | Missing directory exits 2. | Verified |

## Choices

- `no-applicable-rules` is listed in `skipped` but does not set `complete=false`. The loaded rule set has nothing to evaluate there, so no regular content is omitted from it. Built-in `secrets/*` rules apply to every language, so this only happens with custom packs.
- `filesScanned` counts files with at least one evaluated line of at most 4,096 characters. Empty files and files made only of long lines are not counted.
- Masking uses every loaded `secrets/*` rule, whatever the file's language.

## Checks run

- `node auditkit/scan/check-safety-04.mjs`: exit 0, 8 checks. It also runs `auditkit/scan/scan.test.mjs` and `auditkit/scan/check-core-04.mjs` as children with a minimal environment and an absolute writable `TMPDIR` under `test/scratch/`. Any failure exits 1.
- Against the unmodified trunk scanner the same check fails (marker leaked). That confirms it detects rules-secrets-01.

## Limitations

These tests do not certify security. The caps are a mitigation. They do not prove that the
regexes run in linear time: a line under 4,096 characters still runs every rule, and a future
rule could be slow within that limit. Redaction covers only lines that a loaded `secrets/*` rule
recognises. It does not remove secrets comprehensively. These can still disclose material:
values the rules do not recognise, such as secrets in other formats or names, or on lines with
only non-secret findings (the control line keeps its excerpt); file paths and file names; and
manual findings passed to `report`. Treat scan output as sensitive. The growing-file bound
comes from the read loop's cap+1 buffer and was verified by review rather than by a
deterministic race test. The Markdown report was not rendered here, because `report` belongs to
another target. It prints the `excerpt` field, which is now `[REDACTED]` on secret lines.
