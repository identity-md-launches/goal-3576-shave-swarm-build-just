# Solidity pack review 04 (kit-repair-04 / rules-solidity)

Base revision: c110997affec351959a950f41cb68ff7f0a59adf. Baseline lines refer to `auditkit/rules/solidity.mjs` there.
Tests do not certify security; patterns are single-line heuristics, not AST/dataflow, and do not look across lines.
Check: `node auditkit/rules/fixtures/solidity/check-04.mjs` (runs the whole pack suite in one bounded child (120 s), then one
isolated child per growth case (20 s timeout), then a self-test that a failing child is detected; any failure, timeout or
unparsable child output exits 1).

| ID (prefix `rules-solidity-`) | Sev | Baseline | Observed -> Expected | Change | State |
|---|---|---|---|---|---|
| unchecked-call-nested-receiver | high | :41 | `payable(address(to)).call{value:1}("")` and `if (x) to.call{value:1}("")` not reported -> candidates | receiver allows one nested paren level; optional `if/while (...)`/`else` prefix | fixed (tests) |
| unchecked-call-false-positives | high | :41 | multi-argument `token.send(to,amount,"")` reported -> excluded | `send` branch accepts a single top-level argument only | fixed; wrapped assignments (continuation line of a split `(bool ok,) =\n to.call(..)`) remain a line-rule limit, pinned by test |
| public-initializer-name-prefix | medium | :97 | `initialSupply() view`, `initiateWithdrawal()`, `setUp()` reported -> not | name must be initialize/initializer/init/setup optionally followed by `[A-Z_0-9]...`; `setUp` dropped; heads declaring view/pure skipped | fixed (tests) |
| public-initializer-ignores-guard | medium | :97-98 | advice told to add a guard that may exist -> verify existing guards | advice reworded as "candidate only: verify existing guard"; guarded `initializer` heads deliberately still reported as leads | fixed (test) |
| quadratic-regex-long-lines | medium | :17/25/57/65/89/97/121 | seven repeated units quadratic | see below | mitigated (see below) |
| arbitrary-call-target-misses | medium | :137 | cast `payable(to).call{value: msg.value}`, option order `{gas:1, value: msg.value}`, other names (`owner`) missed | none | open (pinned by tests) |
| assembly-delegatecall-missed | high | :25 | Yul `delegatecall(gas(), ...)` has no `.` so is missed | none | open |
| comment-guard-scope | low | :7 | only lines *starting* with a comment are skipped: trailing `// require(tx.origin == o)` and string contents are reported; `/* c */ code` is skipped | none | open |
| tx-origin-intentional-eoa-check | low | :17 | `require(tx.origin == msg.sender)` is reported though it is an intentional EOA check | none | open (advice mentions only phishing) |
| weak-randomness-inconsistent | medium | :57 | `block.number % n` and `(block.timestamp / 1 hours) % 24` missed while `block.timestamp % n` reported | none | open |
| transfer-send-arg-shape | medium | :65 | token methods with one argument (`IERC20Like(t).transfer(amount)`) reported; depth>=3 nesting (`to.transfer(f(g(h(1))))`) and multi-arg `send` missed. Commas inside nested parens (`to.transfer(min(a, b))`) are now reported (baseline missed them) | argument scan is `(?:[^,;()]|PAREN2)*` for linearity | open/limited |
| encodepacked-comma-anywhere | low | :121 | any comma before `;` counts (`keccak256(abi.encodePacked(a), salt)`, `...encodePacked(f(a, b))`); a hash-of-encodePacked nested inside another encodePacked head is no longer scanned past | scan stops at the next `keccak256(abi.encodePacked` | open (new nested miss accepted) |
| pragma-ranges | low | :49/:105 | `||` alternatives: `^0.7.0 || ^0.8.0` flagged outdated; `0.8.19 || 0.8.20` not floating | none | open |
| approve-assembly-contract-check-gaps | medium | :89/:73/:129 | `(1 << 256) - 1` and bare constants not unlimited; `extcodehash` not a contract check; `assembly` with `{` on the next line missed | none | open |
| default-discovery-loads-tests | - | - | scanner-owned | none | not in this scope |
| readme-wrong-rule-id | - | - | docs-owned | none | not in this scope |

## quadratic-regex-long-lines: sizes and outcomes

Method: one line of N repeats of a unit, every pack rule tested once, worst single-rule time, isolated child, 20 s timeout.
Timings are machine dependent and recorded, not asserted.

Baseline (worst ms at N=1000/2000/4000): `require(` 5.7/22.7/90; `a.delegatecall{` 9.5/38.5/153; `keccak256(` 9.0/38.5/152;
`a.send(` 5.0/19.8/78.5; `a.approve(` 10.1/39.9/156; `function init() ` 11.5/45.5/197; `keccak256(abi.encodePacked(` 26/100/398
(4x per doubling: quadratic).

After (N=1000..16000; largest line 432 000 chars): every unit stays under about 2 ms at N=16000 (e.g. `a.send(` 1.8 ms,
`keccak256(abi.encodePacked(` 1.6 ms) and roughly doubles when N doubles (linear).

Changes: tx-origin and weak-randomness use an atomic first-opener lookahead `(?=(.*?OPEN))\1` before `.*TARGET`
(equivalent to the old "opener then target later" since a later opener's tail is a subset of the first's); unlimited-approve the same;
delegatecall/call options use `[^{}]*` (stops at the next brace); transfer-send and send use a one-level-nested
paren alternation with disjoint branches; initializer head scans are tempered to stop at the next `function`;
encodePacked comma scan stops at the next `keccak256|sha256(abi.encodePacked`.
Not a proof: other inputs than these seven units were not exhaustively explored. The scanner's line-length cap is an independent mitigation.
State: the seven reproduced units are mitigated (benchmarked linear); direct-pattern growth on untested shapes is open/unverified.

## Check harness (run 3 repair)

A previous run's check exited 1 when re-run on another machine (its output was not shareable). Not reproducible here on
Node 24.22 or Node 20.20, so the harness was made independent of the host environment:
- children get a minimal environment (only TMPDIR/TMP/TEMP pointing at a fresh absolute writable dir; no inherited
  NODE_OPTIONS / NODE_TEST_CONTEXT or other host variables);
- temp dir: OS temp if writable, else `test/scratch/` or the fixture dir inside the checkout; removed afterwards;
- the suite runs by executing the test file (node:test in-process in that child) instead of nested `node --test`
  spawning; pass/fail counts are parsed from either the spec (`ℹ`) or TAP (`#`) summary, and the exit code, a
  zero fail count and pass == tests are all required;
- child JSON is parsed defensively; timeouts are reported as `TIMEOUT>20000ms`; printed paths are made relative;
- the in-suite coarse growth bound was loosened from 3 s to 10 s per unit (still bounded, not a timing claim).
Verified: exit 0 (Node 24 and 20); exit 0 with `TMPDIR=/nonexistent` (fallback); exit 1 when a scratch copy of the suite
has a broken case (failure printed, propagated); `--pack <baseline>` reproduces quadratic growth
(`function init() ` 6.0 -> 78.9 ms, `keccak256(abi.encodePacked(` 11.3 -> 154 ms for N=1000 -> 4000).
Extra probe (scratch, not shipped): 25 further units (`to.call(`, `if (x) `, `tx.origin`, `function initialize(`, `((`,
`abi.encodePacked(`, `pragma solidity `, ...) at N=2000/4000/8000 all stayed below 1 ms; still not a proof.

## Checks
- `node --test auditkit/rules/solidity.test.mjs`: 49 tests pass (23 original plus regressions and pinned limits).
- `node auditkit/rules/fixtures/solidity/check-04.mjs`: exit 0 (Node 24.22.1 and Node 20.20.2).
- `forge fmt --check`: not applicable (no Solidity project files changed).
