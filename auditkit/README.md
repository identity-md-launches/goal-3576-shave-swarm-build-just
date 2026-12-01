# auditkit

auditkit inventories a working tree, scans it with line patterns and turns the evidence
into a first-pass Markdown report. A pattern hit is a lead for human review. Rule
severities are assigned by the pack authors. An empty scan is not a clean audit.

Use Node.js 20 or later. The built-in kit uses the Node.js standard library, requires
no install step and makes no network requests. Inventory can use Git when available.
From the repository root, run `node auditkit/docs/check-04.mjs` to check the examples.

## Commands and CI

Run these commands from the directory containing `auditkit/`, or invoke the scripts
by absolute path from another working directory. Relative arguments resolve from
the working directory.

```text
node auditkit/inventory/inventory.mjs <dir> [--out file] [--skip name-or-path]...
node auditkit/scan/scan.mjs <dir> [--out file] [--skip name-or-path]... [--rules folder] [--fail-on severity]
node auditkit/report/report.mjs --inventory file --findings file [--manual file] [--out file]
node auditkit/run/run.mjs <dir> [--out folder] [--skip name-or-path]... [--fail-on severity]
```

| Stage | No `--out` | 0 | 1 | 2 |
|---|---|---|---|---|
| Inventory | JSON on stdout | Inventory produced | — | Usage or input/output error |
| Scan | JSON on stdout | Scan produced and gate did not trigger | Scan produced and gate triggered | Usage, pack, or input/output error |
| Report | Markdown on stdout | Report produced | — | Usage, invalid or unreadable evidence, or write error |
| Run | Files in `cwd/audit-out`, empty stdout | Stages completed and gate did not trigger | Stages completed and gate triggered | Usage, output refusal, or execution failure |

Inventory and run accept `--option=value` and `--` before a dash-prefixed directory.
Report accepts `--option=value`. Scan takes the directory first and separate flag
and value arguments. Pass custom rules to scan, and manual findings to report.

Only scan and run accept `--fail-on`. Severity order is `high`, `medium`, `low`,
`info`. For example, `--fail-on medium` returns 1 for any emitted high or medium finding.
The gate uses scan counts **after suppression**. Manual findings, review dispositions and
coverage omissions do not affect it. CI can collect the artifacts on status 1.

The corresponding module exports are stage-specific. `inventory(dir, options)` is
synchronous, returns the document and can write it via `options.out`. Its failures
throw. `await scan(dir, {rules, skip, exclude})` returns the document and can reject.
Scan's CLI handles output and gating. `report(argvOrOptions)` returns
`{code, markdown?, error?}`, and `renderReport(inventory, findings, manual?)` returns
Markdown or throws on invalid records. `await run(dir, options)` launches stages and
returns `{status, stages, files, error?}`. See the modules for supported arguments.
The example check exercises the CLIs and report validators.

## Run and output ownership

For a project with `src/Vault.sol` containing the one line below, followed by a newline:

```solidity example-source
require(tx.origin == owner);
```

```sh
node auditkit/run/run.mjs ./project --fail-on high
```

This example exits 1 with empty stdout and publishes `inventory.json`, `findings.json`,
`AUDIT-REPORT.md` and `.auditkit-run.json` in `./audit-out` relative to the invocation
directory. Without the gate, the same example exits 0.

The runner stages all three outputs in a fresh directory under the output folder.
It rechecks ownership before publication. A reserved output can be replaced only
when it is regular and its SHA-256 matches an entry in the regular
`auditkit-run-output@1` marker. Edited or unowned reserved files are refused. Choose
a different folder or move the conflicting files. The runner refuses an output
directory equal to the audited root, a linked output directory or linked path
component except the working directory or its ancestors, and linked or nonregular
reserved destinations.

A stage failure leaves prior outputs in place. On SIGINT/SIGTERM before publication,
the CLI forwards the signal to the active stage, waits for it, cleans staging and
returns 2. Publication uses individual renames. During publication the marker covers
both old and new hashes so a later run can replace a partly published set. A hard
kill can leave staging behind. Use one runner per output folder. The checks and
renames do not protect against concurrent path changes.

Standalone inventory and report refuse final output symlinks and replace their
output via a rename. Inventory can create missing parent directories. Scan refuses a
final output symlink and writes directly, so a failed scan write can leave partial
output. Scan and report require an existing output parent. Inventory and scan each
exclude their own output when it is inside the target, including aliases through
parent directories. Put separate stage artifacts outside the walked target when possible.

## Walk, skips and coverage

Both walks descend into directories and include regular files. Symlink entries and
special entries such as pipes, sockets and devices are omitted. Directory names
`.git`, `node_modules` and `auditkit` are skipped at any depth. Repeat `--skip` for
additional directories. An ordinary name such as `vendor` or `vendor/` skips every
directory of that name. A normalized nested path such as `packages/app/vendor`
selects that subtree relative to the root. Matching is literal and case-sensitive,
with no globs. Skip options apply to directories, so a file of the same name remains
eligible.

Both stages convert backslashes to slashes in skip arguments. Inventory strips trailing
slashes, ignores the resulting empty string or `.`, and treats any remaining value
containing a slash as a path after stripping leading `./` prefixes. Other values
match directory names. Interior and leading slashes are otherwise preserved.
Scan removes empty and `.` components anywhere, ignores an empty result, and selects
by name if only one component remains. Neither stage resolves `..` in skip values.
Use relative selectors. In particular, inventory interprets `./generated` as
root-relative and scan treats it like a bare name. The runner forwards
`./<relative-output-path>` to both stages for in-target output. Nested output is
excluded by path. With top-level output, scan may also skip same-named nested
directories that inventory includes. Use an external output folder when that matters.

Language classification is case-insensitive by extension.

| Language | Extensions |
|---|---|
| solidity | `.sol` |
| javascript | `.js`, `.mjs`, `.cjs`, `.jsx` |
| typescript | `.ts`, `.tsx`, `.mts`, `.cts` |
| other | All remaining extensions |

The producers emit absolute roots and slash-delimited root-relative file paths. A
literal backslash can occur in a POSIX filename. Inventory rejects invalid UTF-8
filenames. It hashes raw bytes and counts LF, CRLF and CR as line breaks, with one
line for an unterminated tail. NUL-containing files and files over 2,097,152 bytes
are still hashed, with role `other` and zero lines. Invalid UTF-8 content without
NUL within the cap can still have inventory lines counted from bytes.

Scan counts the same newline forms. For files with applicable rules it checks the
2,097,152-byte cap, NUL and strict UTF-8 before evaluating lines. Lines over 4,096
UTF-16 code units are skipped, including for suppression, and later eligible lines
are still evaluated at their original coordinates. The caps limit work but cannot
guarantee fast regex evaluation. Coverage records `oversized`, `binary`,
`invalid-utf8`, `long-line` (with line number) and `no-applicable-rules`. All but
`no-applicable-rules` set `complete: false` and trigger a CLI warning. Files with
at least one evaluated line count toward `filesScanned`. Configured exclusions and
nonregular walk entries are outside this accounting. Read errors can fail the stage.

## Inventory and scan JSON

The following complete documents show the one-line sample with an illustrative
absolute root and no applicable Git HEAD. Inventory rows are sorted by path.
Roles are `source`, `test`, `config`, `doc` or `other`.

```json inventory
{
  "schema": "auditkit-inventory@1",
  "root": "/example/project",
  "revision": null,
  "provenance": { "kind": "working-tree", "verified": false },
  "files": [
    {
      "path": "src/Vault.sol",
      "language": "solidity",
      "role": "source",
      "lines": 1,
      "bytes": 29,
      "sha256": "f5ea03d581f2bdfe157cbb83a2f2bad19a1d3e60bd38ffaa43ea3e71dfbe60e1"
    }
  ],
  "totals": {
    "files": 1,
    "lines": 1,
    "byLanguage": {
      "solidity": { "files": 1, "lines": 1 },
      "javascript": { "files": 0, "lines": 0 },
      "typescript": { "files": 0, "lines": 0 },
      "other": { "files": 0, "lines": 0 }
    }
  }
}
```

`revision` is an inventory-only Git HEAD reference when available for the folder
(40 or 64 hex digits), otherwise null. Inventory hashes describe bytes read from
the working tree, which can include dirty and untracked files. Scan emits no
revision or per-file hashes. Even matching roots and counts leave snapshot identity
unverified.

```json findings
{
  "schema": "auditkit-findings@1",
  "root": "/example/project",
  "findings": [
    {
      "rule": "solidity/tx-origin-auth",
      "severity": "high",
      "title": "tx.origin used in an authorization check",
      "path": "src/Vault.sol",
      "line": 1,
      "excerpt": "require(tx.origin == owner);",
      "advice": "Authorize with msg.sender. tx.origin is the original signer, so any contract the user calls can act as them (phishing)."
    }
  ],
  "summary": { "high": 1, "medium": 0, "low": 0, "info": 0 },
  "coverage": { "complete": true, "filesScanned": 1, "rulesLoaded": 36, "skipped": [] }
}
```

Findings sort by path, line and rule. Excerpts are trimmed and limited to 200
UTF-16 code units unless masked. When any loaded `secrets/*` rule matches a line,
scan uses `[REDACTED]` for every emitted finding on it, even if the secret hit
itself was suppressed. Report also masks excerpts on `secrets/*` records in scan
and manual input. Unrecognized values, names, paths, titles, advice and other free
text can still expose secrets. Treat findings JSON and reports as sensitive.

## Rule packs and suppression

Scan loads default packs from `auditkit/rules/`. A custom `--rules folder` replaces
the default set and imports trusted JavaScript in the scanner process. Packs can
execute code with that process's privileges. The loader looks at immediate entries
in sorted name order. It loads regular lowercase-extension `.mjs` files except
`*.test.mjs`, rejects regular `.MJS` entries and rejects symlinks with either of
those extensions, even linked test modules. Other extension spellings and
subdirectories are ignored. An empty array is allowed in one pack, but zero rules
across the directory fails with status 2. Import and validation failures also exit 2.

Save this example as `example.mjs` in a dedicated pack folder. In the one-line
example project, this pack emits no findings and `--fail-on high` exits 0.

```js custom-pack
export default [
  {
    id: 'example/review-marker',
    title: 'Review marker',
    severity: 'info',
    languages: ['*'],
    pattern: /REVIEW_MARKER/,
    advice: 'Check the review notes for this marker.',
  },
];
```

Each pack exports a default array. IDs are unique, begin with the case-sensitive
basename without `.mjs` plus `/`, and end with one nonempty slash-free token without
whitespace. Title and advice must be nonblank strings. Severity uses one of the
four lowercase levels. Languages are a nonempty array of supported language names
or exactly `['*']`. The pattern is a RegExp without `g` or `y`, tested per line.

Use a directive whose comment text starts with `auditkit-ignore` after optional
whitespace. Put whitespace before the exact rule ID. After the ID, a
whitespace-separated reason is optional. Review each directive and record a reason.

```solidity suppression
// auditkit-ignore solidity/tx-origin-auth -- fixture exercises standalone suppression
require(tx.origin == owner);

require(tx.origin == owner); // auditkit-ignore solidity/tx-origin-auth -- fixture exercises inline suppression
```

Scanning this replacement content with `--fail-on high` emits zero findings and
returns 0. A comment after non-whitespace on the same line applies to that line.
A standalone directive with only whitespace outside the comment applies only to
the immediately following line. Blank lines count, and an inline directive does
not carry forward. The parser recognizes `//`, `#`, `/* … */` and `<!-- … -->`
on a single line and skips comment markers inside single, double and backtick
quotes on that line. It tracks no multiline lexical state. Pack regexes still
evaluate the source line as written.

The shipped patterns use conservative, bounded heuristics. Solidity checks can miss
Yul delegatecalls, cast or reordered value-call options, deep argument nesting and
multiline forms. Single-line comment guards, intentional EOA checks, pragma ranges
and encodePacked comma detection can misclassify code. Web checks can match inert
comments, strings and namespace URIs, and can miss indirect or bracket calls,
receiver aliases, reordered approval options and some random token variable names.
Secrets checks look for selected names and shapes, including quoted password, API
key and token assignments, 64-hex key assignments, selected PEM headers and
credential-bearing URLs. Bare `key` assignments or quoted placeholders can flag
benign values. Typed, unquoted or template assignments, provider-specific tokens,
Bearer headers and PGP armor can escape detection. See the [Solidity ledger](rules/solidity-REVIEW-04.md),
[web ledger](rules/web-REVIEW-04.md) and [secrets ledger](rules/secrets-REVIEW-04.md)
for individual cases.

## Report and manual findings

```sh
node auditkit/report/report.mjs --inventory audit-out/inventory.json \
  --findings audit-out/findings.json --manual manual.json --out REVIEW.md
```

Inventory must be an object with schema `auditkit-inventory@1` and a `files` array.
Each record needs a unique nonempty relative path without empty, dot or dot-dot
segments, NUL, a drive-absolute prefix or UNC prefix. `lines` and `bytes` are
nonnegative safe integers. Optional `language`, `role` and `sha256` fields must
be strings. Report accepts the hash as metadata without checking its format or
comparing it to source files.

Scan input needs schema `auditkit-findings@1` and a `findings` array of objects.
Every scan record needs nonempty string `path`, `rule` and `severity`, string
`title`, `excerpt` and `advice`, and a positive safe integer `line`.
Optional `column` must also be a positive safe integer. Scan finding paths are
checked as strings. If supplied, scan `coverage` needs a boolean `complete`,
nonnegative safe-integer `filesScanned` and `rulesLoaded`, and a `skipped` array
with relative paths, nonempty string reasons and optional positive safe-integer
line numbers. Older evidence without coverage renders as coverage unavailable.

A manual document is an object containing a `findings` array of objects. Its schema
is optional and, if present, must be `auditkit-findings@1`. Record fields are
optional, with string checks for supplied text and positive safe-integer checks
for supplied coordinates. For review work, use a unique `manual/<name>` ID, a
path from the inventory, a one-based line and the reviewer's assessed severity.
This minimal manual example leaves severity for the reviewer and renders one
Unrated finding.

```json manual
{
  "findings": [
    {
      "rule": "manual/authorization-review",
      "title": "Review the authorization assumption",
      "path": "src/Vault.sol",
      "line": 1,
      "advice": "Confirm the caller and asset assumptions with the owner."
    }
  ]
}
```

The report matches known severities case-insensitively and groups unknown values
and omitted manual severities under Unrated. Manual and scan findings are shown
in separate sections. Input shape failures exit 2. Optional root metadata must
be a nonempty string, and optional revision metadata may be null or a nonempty
string. The report displays the supplied metadata separately and flags differing
supplied roots or revisions. Paths absent from inventory are flagged in the
finding list. Aggregates are recomputed from records and invalid or inconsistent
supplied counts produce evidence warnings. These diagnostics still permit status
0. Scan and manual summaries and inventory totals may be omitted. For supplied
inventory language buckets, legacy numeric values are compared as line counts.
The report labels scan snapshot identity unverified.

## Review process

1. Fill in the owner's TODOs in [TARGET.md](TARGET.md), including exact source,
   revision, scope, trust assumptions and assets at risk.
2. Run the kit on the selected working tree. Verify the intended bytes and
   exclusions independently of the inventory HEAD reference. Inspect coverage
   and review suppression decisions.
3. Work through [CHECKLIST.md](CHECKLIST.md). Confirm or dismiss pattern leads
   in review notes and enter independent findings through `report --manual`.

Logic, cross-call access control, deployment assumptions and economics still need
review. The owner's separate product source has not been identified and remains
unaudited. The example tests do not certify security.
