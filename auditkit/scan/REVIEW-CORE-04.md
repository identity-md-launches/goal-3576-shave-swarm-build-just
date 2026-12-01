# Scan core review ledger

Baseline: `c110997affec351959a950f41cb68ff7f0a59adf` (`auditkit/scan/scan.mjs`).

| ID | Severity | Baseline location | Observed behavior | Expected behavior | Change | Checks | State |
|---|---|---|---|---|---|---|---|
| scan-001 | High | `scan.mjs:23` | Every lowercase `.mjs` entry was imported, including component tests. | Exclude `.test.mjs` before import; malformed production packs remain fail closed. | Test modules are excluded; default discovery still validates and imports production packs. | `node auditkit/scan/check-core-04.mjs`; component tests | Fixed |
| scan-002 | High | `scan.mjs:64-108` | Ignore detection used substrings and could accept unrelated occurrences. | Require an exact `auditkit-ignore` directive and exact rule ID inside a supported comment. | Added comment scanning for `//`, `/* */`, `#`, and `<!-- -->`, while skipping quoted strings. | Regression cases for literals, `auditkit-ignored`, and exact IDs | Fixed |
| scan-003 | High | `scan.mjs:64-108` | A directive on a separate line could suppress too broadly. | Inline comments suppress that line; a comment-only directive suppresses only the next line. | Distinct inline and standalone checks; an optional reason follows the ID. | Inline and standalone pair cases | Fixed |
| scan-004 | Medium | `scan.mjs:64-108` | Rule matching did not reliably protect IDs from prefix collisions. | Match the whole rule ID only. | Directive ID is compared exactly, without substring matching. | `signals/hit` versus `signals/hit-extra` regression cases | Fixed |
| scan-005 | High | `scan.mjs` | Secret redaction work was assigned to `scan-safety`. | Apply the safety target's redaction changes. | Not modified in this target. | Not run here | Open (delegated) |
| scan-006 | Medium | `scan.mjs:85` | `--skip` only matched directory basenames; it could not select a single nested subtree. | Bare names match at every depth; normalized relative paths skip only their subtree; files with the same name remain. | Separate name and path skip sets; normalize slash styles, `.` components, and trailing separators. | Nested sibling, repeated option, and same-named file regression cases | Fixed |
| scan-007 | High | `scan.mjs` | Additional safety behavior was assigned to `scan-safety`. | Apply the safety target's changes. | Not modified in this target. | Not run here | Open (delegated) |
| scan-008 | Medium | `scan.mjs` | CR parity work was assigned to `inventory`. | Apply the inventory target's parity changes. | Not modified in this target. | Existing scanner CRLF test retained | Open (delegated) |
| scan-009 | Medium | `scan.mjs:90` | A report written inside the target could be scanned and perturb later runs. | Exclude `--out`, including canonical path aliases. | Canonicalize output and candidate file paths and exclude the output before reading. | Two-run stable-path regression through a `..` alias | Fixed |
| scan-010 | Medium | `scan.mjs:23` | Uppercase `.MJS` packs were silently ignored; no production rules were accepted. | Reject uppercase extensions and empty production rule sets with status 2. | Explicit errors for `.MJS` and zero discovered rules. | CLI status and diagnostic regressions | Fixed |
| scan-011 | High | `scan.mjs:23` | Symlink pack entries could execute an unreviewed target. | Reject linked pack entries; do not describe trusted regular modules as sandboxed. | Reject symbolic links named as rule modules. Regular production packs still execute trusted code. | Symlink rejection regression | Fixed; trusted pack code remains executable by design |
| rules-web-language-ext-mts-cts | Low | `scan.mjs:13` | `.mts` and `.cts` were classified as `other`. | Recognize both as TypeScript. | Added both extensions to TypeScript mapping. | `.mts` and `.cts` finding regressions | Fixed |

## Limitations

This is a bounded regression check, not a security certification. Rule packs are trusted
JavaScript modules and execute in the scanner process. The comment reader recognizes
single-line `//` and `#`, block `/* */`, and HTML `<!-- -->` comments on each source line;
it is not a language parser and does not model multiline lexical state. Findings remain
line-pattern hints and require human review.

## Run 3 note

The check's default-pack case now scans a disposable fixture (not the repository root, whose
unrelated unreadable files made it environment-dependent) and ignores host Node runtime
warnings such as `[UNDICI-EHPA]` on stderr, which caused the previous remote failure.
