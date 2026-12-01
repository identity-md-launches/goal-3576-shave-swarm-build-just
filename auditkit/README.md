# auditkit

auditkit is a small set of Node.js tools you run over a project folder. It produces a
**first-pass audit report**. It does two things:

1. **First-pass screen.** It lists every file in the project (the *inventory*) and checks
   each line against pattern rules (the *scan*). The result is a list of places a reviewer
   should look at first.
2. **Review procedure.** It gives a fixed order of work (`auditkit/TARGET.md`, then the
   tools, then `auditkit/CHECKLIST.md`). It also gives a way for a human reviewer to add their
   own findings (`--manual`), so the final report holds the screen and the reviewer's
   judgement side by side.

## What auditkit is not

auditkit is **not a reviewer's judgement** and it is not an audit.

- The rules are regular expressions tried one line at a time. They do not understand
  control flow, types, inheritance, deployment or economics. A finding means "look here".
  It does not mean "this is a bug".
- If the scan reports nothing, that does **not** mean the code is safe. Most serious
  defects (logic errors, broken access-control design, oracle and pricing problems,
  upgrade mistakes) do not match any line pattern.
- Severities on rule findings are the severities the rule author chose. They are not an
  assessment of this project. Only a reviewer can confirm a finding, dismiss it or
  re-grade it.
- A report produced only by the screen should never be presented as an audit.

## Requirements

- Node.js 20 or later.
- Nothing else. The kit uses only the Node.js standard library (ES modules, `.mjs`). It has no
  `package.json`, needs no install step and makes no network requests.

Run the tests with:

```sh
cd auditkit && node --test
```

## Commands

Every command is run as `node auditkit/<name>/<name>.mjs` from the folder that contains
`auditkit/`. Each command writes to standard output unless you pass `--out`. Each module
also exports a function with the same name as the command (`inventory`, `scan`, `report`,
`run`), so you can call it from another script.

### Exit status (all commands)

| Status | Meaning |
|---|---|
| `0` | Success. |
| `1` | A finding is at or above the `--fail-on` severity. |
| `2` | Wrong usage (unknown or missing arguments) or input that cannot be read. |

Severities from highest to lowest are `high`, `medium`, `low`, `info`. For example,
`--fail-on medium` exits with `1` if there is any `medium` or `high` finding.

### How files are walked and classified

- Folders named `.git`, `node_modules` and `auditkit` are always skipped. So is every folder
  named by a `--skip` option. Repeat `--skip` to skip more than one name, for example
  `--skip lib --skip out`.
- The language comes from the file extension:

  | Language | Extensions |
  |---|---|
  | `solidity` | `.sol` |
  | `javascript` | `.js` `.mjs` `.cjs` `.jsx` |
  | `typescript` | `.ts` `.tsx` |
  | `other` | everything else |

- Every path in the JSON output is relative to the audited folder, uses forward slashes and
  is sorted.

### inventory

```
node auditkit/inventory/inventory.mjs <dir> [--out file] [--skip name]
```

This lists every file the walk reaches. Example:

```sh
node auditkit/inventory/inventory.mjs ../my-project --skip lib --out inventory.json
```

Output (`auditkit-inventory@1`):

```json
{
  "schema": "auditkit-inventory@1",
  "root": "../my-project",
  "revision": "3f1c2e0d9a...",
  "files": [
    {
      "path": "src/Vault.sol",
      "language": "solidity",
      "role": "source",
      "lines": 212,
      "bytes": 7431,
      "sha256": "9b1d...e4"
    }
  ],
  "totals": {
    "files": 1,
    "lines": 212,
    "byLanguage": { "solidity": 1 }
  }
}
```

- `role` is one of `source`, `test`, `config`, `doc` or `other`.
- `revision` is the Git commit of the audited folder. It is `null` when the folder is not
  in a Git repository.
- `sha256` lets you show later that the report describes exactly these bytes.

The example values are only examples. The tool decides the exact form of `root` and the
contents of `byLanguage`.

### scan

```
node auditkit/scan/scan.mjs <dir> [--out file] [--skip name] [--rules folder] [--fail-on severity]
```

This checks every walked file against the rule packs. By default the packs come from
`auditkit/rules/`. Use `--rules` to point at another folder of packs. Example:

```sh
node auditkit/scan/scan.mjs ../my-project --skip lib --out findings.json --fail-on high
echo $?   # 1 if any high finding was reported
```

Output (`auditkit-findings@1`):

```json
{
  "schema": "auditkit-findings@1",
  "root": "../my-project",
  "findings": [
    {
      "rule": "solidity/tx-origin",
      "severity": "high",
      "title": "tx.origin used",
      "path": "src/Vault.sol",
      "line": 48,
      "excerpt": "require(tx.origin == owner);",
      "advice": "Authorise with msg.sender; tx.origin can be relayed through a malicious contract."
    }
  ],
  "summary": { "high": 1, "medium": 0, "low": 0, "info": 0 }
}
```

- Findings are sorted by `path`, then `line`, then `rule`.
- `excerpt` is the matched line with surrounding spaces removed. It is at most 200
  characters long.
- `summary` counts the findings at each severity.

The rule id in this example shows the form of a finding only. Look in `auditkit/rules/` for
the rules that are actually shipped.

### report

```
node auditkit/report/report.mjs --inventory file --findings file [--manual file] [--out file]
```

This combines an inventory, the scan findings and, if you give one, a reviewer's manual
findings file into one report. Example:

```sh
node auditkit/report/report.mjs \
  --inventory inventory.json \
  --findings findings.json \
  --manual review/manual-findings.json \
  --out REPORT.md
```

If an input file is missing or is not valid JSON of the expected schema, the command exits
with `2`.

### run

```
node auditkit/run/run.mjs <dir> [--out folder] [--skip name] [--fail-on severity]
```

This runs inventory, scan and report in one step. `--out` names a **folder** (not a file),
and the outputs of the steps are written into it. Without `--out` the result goes to
standard output. Example:

```sh
node auditkit/run/run.mjs ../my-project --skip lib --out audit-out --fail-on medium
```

`--fail-on` works as it does for `scan`. You can use `run` in CI to stop a build that has
unreviewed findings at or above a chosen severity.

## Adding a rule pack

A rule pack is one file, `auditkit/rules/<pack>.mjs`. Its default export is an array of
rules:

```js
// auditkit/rules/myproject.mjs
export default [
  {
    id: 'myproject/unchecked-call',      // "<pack>/<name>"; <pack> is the file name
    title: 'Low-level call result ignored',
    severity: 'medium',                  // high | medium | low | info
    languages: ['solidity'],             // language names from the table above, or ['*']
    pattern: /\.call\{?.*\(.*\);\s*$/,   // RegExp, NO g or y flag; tried line by line
    advice: 'Check the returned success flag, or use a wrapper that reverts on failure.',
  },
];
```

Follow these rules when you write a pack:

- `id` must start with the pack's file name and a slash. For example, every rule in
  `rules/myproject.mjs` has an id that starts with `myproject/`.
- `languages` uses only `solidity`, `javascript`, `typescript` and `other`, or `["*"]` for
  all files.
- `pattern` must not use the `g` or `y` flag. Those flags make a RegExp keep state between
  lines, so it would silently miss matches. The pattern is tried against one line at a
  time, so it cannot match across lines.
- Keep the advice short and actionable. It is copied into every finding.

To test a pack, put sample source files in a folder named `fixtures` (for example
`auditkit/rules/fixtures/myproject/`). Then add a `*.test.mjs` file next to the code that
scans the sample files and checks the findings it expects. Sample files must not be named
`*.test.*` or `test*`, so that `node --test` does not try to run them. To use packs that
are not in `auditkit/rules/`, pass their folder with `--rules`.

## Silencing one line

To stop a rule from reporting a line, write `auditkit-ignore` and the rule's id on that
line, or on the line just above it:

```solidity
// auditkit-ignore solidity/tx-origin -- only used in the emergency pause path, reviewed 2026-11
require(tx.origin == guardian);

require(tx.origin == guardian); // auditkit-ignore solidity/tx-origin
```

- The comment silences only the rule it names, and only on that line (or the line under
  the comment). Other rules on the same line are still reported.
- Always add a reason. A reviewer should check every `auditkit-ignore` in the project,
  because it hides the screen's output from the report. To list them all:
  `grep -rn auditkit-ignore <dir>`.

## Writing your own findings (`--manual`)

The screen cannot find most real issues, so a reviewer records what they find by hand in
a findings JSON file. This file uses the **same schema as the scan output**,
`auditkit-findings@1`. Pass it to `report` with `--manual`:

```json
{
  "schema": "auditkit-findings@1",
  "root": "../my-project",
  "findings": [
    {
      "rule": "manual/withdraw-reentrancy",
      "severity": "high",
      "title": "withdraw() sends ETH before updating the balance",
      "path": "src/Vault.sol",
      "line": 131,
      "excerpt": "(bool ok, ) = msg.sender.call{value: amount}(\"\");",
      "advice": "Update balances[msg.sender] before the external call (checks-effects-interactions) or add a reentrancy guard."
    }
  ],
  "summary": { "high": 1, "medium": 0, "low": 0, "info": 0 }
}
```

Guidance for manual findings:

- `rule`: use a `manual/<short-name>` id so that manual findings cannot be mixed up with
  rule findings, and keep each name unique.
- `severity`: one of `high`, `medium`, `low`, `info`. This is your own judgement.
- `path`: relative to the audited folder, with forward slashes, exactly as it appears in
  the inventory.
- `line`: the line the issue is anchored on, counting from 1.
- `excerpt`: the trimmed source line, at most 200 characters.
- `advice`: the fix you recommend, or the question for the project's authors.
- Sort `findings` by `path`, then `line`, then `rule`. Make `summary` match the counts.
- Write the impact and the steps to reproduce in `title` and `advice`. Put longer
  write-ups in your own notes and refer to them there.
- If a scan finding is a false positive, do not delete it from `findings.json`. Record your
  decision in your review notes, or silence the line with a reasoned `auditkit-ignore`.

## After launch

Once the kit is in your repository, take these steps in order:

1. **Fill in `auditkit/TARGET.md`.** Record what is being audited: the source location,
   the exact commit, what the code is meant to do, who is trusted, and what is at risk.
   The other steps depend on this record. Without it, a report cannot say what it covers.
2. **Run the kit over your project:**

   ```sh
   node auditkit/run/run.mjs <your-project-dir> --skip lib --out audit-out --fail-on high
   ```

   Check that the inventory `revision` matches the commit in `TARGET.md`. Check that
   `files` covers everything in scope. Use `--skip` to leave out vendored code.
3. **Work through `auditkit/CHECKLIST.md`.** Go through it item by item. Confirm or dismiss
   each scan finding. Write down what you find yourself as a `--manual` findings file, then
   produce the final report again with `report --manual`.

The report is complete only after step 3. The output of step 2 alone is a screen and not
an audit.
