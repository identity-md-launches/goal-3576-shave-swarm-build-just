# Post-Scan Reviewer Checklist

Use this after reviewing the inventory and automated findings. For every item,
record concrete evidence: source path and line or symbol, relevant configuration
or deployment artifact, test name and result, and a short conclusion. Mark an
item `not applicable` only with evidence explaining why.

## Access control

- [ ] Which functions, endpoints, commands, or roles can change sensitive state or move value, and who can invoke each one?
  - **Evidence:** authorization path(s), role or permission configuration, caller restrictions, and tests covering allowed and denied callers.
- [ ] Are privileged actions protected consistently, including indirect calls, initialization, recovery, and emergency paths?
  - **Evidence:** access-control implementation and call graph, initialization sequence, administrative procedures, and negative authorization tests.

## Value flows

- [ ] Where do funds, tokens, balances, credits, fees, or other valuable assets enter, move, accrue, and leave the system?
  - **Evidence:** end-to-end flow map with source paths/symbols, accounting state, transfer or settlement calls, and representative tests.
- [ ] Are amounts, units, rounding, limits, and accounting updates correct across normal, boundary, and failure cases?
  - **Evidence:** arithmetic and conversion code, invariants or assertions, boundary-value tests, and reconciliation or event records where applicable.

## External calls

- [ ] What external contracts, services, libraries, callbacks, or user-controlled targets are called, and what assumptions are made about them?
  - **Evidence:** call sites and interfaces, target-selection logic, trust/allow lists, documentation of assumptions, and integration tests or mocks.
- [ ] Can external behavior cause reentrancy, failed calls, stale data, unexpected return values, denial of service, or state inconsistency?
  - **Evidence:** ordering of effects and interactions, error handling, callback guards, retry/fallback behavior, and adversarial tests.

## Input handling

- [ ] Which inputs cross a trust boundary, and are their type, length, range, format, and semantic constraints validated before use?
  - **Evidence:** entry points, validation and parsing code, schema definitions, rejected-input tests, and fuzz/property-test results if available.
- [ ] Can malformed, duplicate, replayed, encoded, or unusually large input change behavior or exhaust resources?
  - **Evidence:** canonicalization and nonce/idempotency logic, size or rate limits, parser behavior, resource-bound tests, and relevant logs or metrics.

## Ownership and upgrades

- [ ] Who controls ownership, roles, configuration, pausing, migration, and upgrade authority, and how are transfers or renunciations handled?
  - **Evidence:** ownership/role code, current or intended authority assignments, transfer procedures, deployment records, and tests for each transition.
- [ ] If the system is upgradeable, can initialization be repeated, storage/layout be corrupted, or an implementation be replaced outside intended governance?
  - **Evidence:** proxy and initializer code, storage-layout review, upgrade authorization path, implementation addresses or manifests, and upgrade simulation tests.

## Tests

- [ ] Do tests cover the intended behavior, permissions, value flows, failures, boundaries, and known historical issues?
  - **Evidence:** test inventory and commands, coverage report if available, named tests for each risk area, and missing-case notes.
- [ ] Are test fixtures, mocks, time controls, and assertions realistic enough to expose the relevant failure modes?
  - **Evidence:** fixture and mock definitions, environment setup, assertions, fork/integration configuration where used, and review notes on gaps.

## Dependencies

- [ ] Which direct and transitive dependencies are security-relevant, and are their versions, sources, licenses, and advisories understood?
  - **Evidence:** lockfiles/manifests, dependency tree or SBOM, pinned revisions/checksums, advisory scan output, and exception approvals.
- [ ] Is locally copied, generated, or vendored code reviewed with the same care as declared dependencies?
  - **Evidence:** locations and provenance of copied/generated code, generation commands, diffs from upstream, and review/test records.

## Build and deployment

- [ ] Is the build reproducible from the documented revision, with compiler/toolchain versions and optimization settings recorded?
  - **Evidence:** build command and output, lockfiles, compiler/runtime versions, build configuration, artifact hashes, and CI result.
- [ ] Does deployment use the reviewed artifacts and safe configuration, including secrets handling, addresses, permissions, initialization, and verification?
  - **Evidence:** deployment scripts/manifests, environment-variable or secret references without secret values, transaction or release records, post-deploy checks, and rollback/incident procedure.

## Review conclusion

- [ ] Have all scan findings been triaged as confirmed, false positive, accepted risk, or needing follow-up?
  - **Evidence:** finding IDs, disposition, rationale, owner, due date, and links to fixes or tracking records.
- [ ] Does the recorded evidence support a release decision for the exact target revision?
  - **Evidence:** completed `TARGET.md`, review date, reviewer identity, outstanding-risk summary, and release/hold decision.
