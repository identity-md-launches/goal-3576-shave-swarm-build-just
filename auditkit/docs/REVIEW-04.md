# Documentation review 04

Target `docs` in batch `kit-repair-04`. Evidence baseline
`c110997affec351959a950f41cb68ff7f0a59adf`. The component contracts were checked on
landed trunk `539880ee1ec3fb7f80ffe7189519a4b6234c2297`, after all eight dependencies
landed. The old README line references below use the pre-edit README on that trunk.
The pinned historical source tree could not be materialized through the shallow
checkout because lazy fetching needed to write to the read-only Git object store.
Historical component source line references come from the component ledgers.

Reproduced from the pre-edit README and landed tools in disposable scratch data.
The README describes stdout for the runner, while the actual runner leaves stdout
empty and writes its four entries under the invocation directory. The old inventory
example shows a relative root, abbreviated hash and numeric language count. The
actual inventory emits an absolute root, complete hash and structured buckets. The
old suppression ID is absent from the shipped Solidity pack.

| ID | Severity | Baseline path and line | Observed → expected | Change and check | State |
|---|---|---|---|---|---|
| docs-run-default-output / run-005 | Low | README.md:43–46,190–195 | Stdout claimed → default artifacts in cwd. | Stage table and runner example. Check compares empty runner stdout, all four filenames, marker hashes, rerun and reserved-output refusals. | Fixed |
| docs-inventory-example-shape | Medium | README.md:90–118 | Relative root, abbreviated hashes and numeric bucket → complete producer JSON. | Compare all fields to emitted inventory after substituting its real root. Verify exact source bytes and hash, four buckets and explicit provenance. | Fixed |
| docs-suppression-example-id / rules-solidity-readme-wrong-rule-id | Medium | README.md:143,243–246 | `solidity/tx-origin` shown → shipped `solidity/tx-origin-auth`. | Validate sample IDs against packs and compare suppressed versus unsuppressed scan output and gate results. | Fixed |
| docs-report-validation-contract | Medium | README.md:181–182,255–294 | Generic schema claim and full manual output shape → distinct record contracts and diagnostics. | Exercise malformed rows/coverage, schema-less manual Unrated example, recomputed counts, path and metadata mismatch diagnostics. | Fixed |
| docs-custom-pack-contract | Medium | README.md:127–128,201–235 | Custom folder behavior and loader limits under-specified → exact discovery, replacement and trust requirements. | Run embedded pack with positive and no-hit cases. Check test-file exclusion, an empty pack alongside a valid pack, a zero-rule directory, uppercase and symlink rejection. | Fixed |
| docs-ci-exit-contract | Medium | README.md:48–57,198–199 | Common status table and “unreviewed” count → stage-specific flags and counts of emitted scan findings. | Assert scan/run 0 and 1, all stages' 2 paths, artifacts on 1, gates after suppression and omissions without an emitted finding. | Fixed |
| docs-revision-provenance | Medium | README.md:114–116,309–310 | HEAD framed as audited commit and hashes as report proof → inventory-only HEAD reference and unverified evidence association. | Validate emitted provenance and report attribution. Dirty/untracked HEAD experiments are covered by the inventory ledger. | Mitigated. Snapshot identity unverified |
| docs-walk-coverage | Medium | README.md:6–8,59–74,82,127 | “Every file” and line implied → explicit entry, encoding, caps and coverage boundaries. | Check link omission, CR coordinates, invalid UTF-8/NUL/line/file caps and an incomplete scan returning 0. | Fixed in docs |
| docs-default-pack-loading | High | scan/scan.mjs:23 | Test files could be imported → only production entries loaded under the documented policy. | Default scan matches the shipped rule count, and custom pack test modules are skipped. | Fixed |
| docs-skip-path-divergence | Medium | README.md:61–63; scan/scan.mjs:85 | Name-only scan described → document actual path parsing and remaining single-component divergence. | Check nested skips, same-named file inclusion and top-level in-target output with a nested namesake. | Mitigated. Grammar divergence open |
| docs-suppression-line-semantics | High | scan/scan.mjs:64–108; README.md:237–252 | Broad line association → exact ID in supported comment with same-line or next-line association. | Run both README directives, assert inline no-carry and wrong-ID emissions. Broader comment-form probes are in scan-core. | Fixed |
| docs-line-number-disagreement | Medium | scan/scan.mjs:93–111; inventory/inventory.mjs:145 | CR-only lines could disagree → CR, CRLF and LF share coordinates. | Same mixed-ending file yields six inventory lines and hits at lines five and six. | Fixed |
| docs-runner-output-inside-target | Medium | run/run.mjs:131–135 | Artifacts added to walks → skip runner output and staging in both stages. | Compare repeat in-tree outputs, including inventory retaining the scan-omitted nested namesake for top-level output. Nested output exactness is exercised in the run ledger. | Mitigated. Namesake divergence open |
| docs-empty-scan-wording | Medium | report/report.mjs:240; README.md:21–27 | Empty scan could be described as “No rule matched” → zero emissions with coverage/suppression caveat and review still required. | Run a suppressed scan through the runner and verify zero JSON records and the rendered empty-scan warning. | Fixed |
| rules-secrets-09 | Low | README.md:127–162 (coverage guidance absent) | No secrets heuristic or sensitivity guidance → documented formats, misses and excerpt masking limits. | Test overlap masking when the secrets finding itself is suppressed. Broader pack cases and report masking are in the component ledgers. | Fixed in docs. Redaction remains a mitigation |
| scope-snapshot | Medium | README.md:114–116,298–315 | The scope procedure relied on matching a HEAD reference → independently establish product scope and evidence identity. | Kept TARGET.md owner TODOs and CHECKLIST.md intact. Report mismatch tests explicitly leave identity unverified. | Open for final audit target |

Component evidence used for the README contracts and remaining heuristics.

- [Inventory](../inventory/REVIEW-04.md)
- [Scan core](../scan/REVIEW-CORE-04.md) and [scan safety](../scan/REVIEW-SAFETY-04.md)
- [Report](../report/REVIEW-04.md) and [runner](../run/REVIEW-04.md)
- [Solidity](../rules/solidity-REVIEW-04.md), [web](../rules/web-REVIEW-04.md) and [secrets](../rules/secrets-REVIEW-04.md)

`node auditkit/docs/check-04.mjs` exits 0 on Linux with Node.js 22. It uses
disposable fixtures and an absolute writable child temporary directory under
`test/scratch`. Nonzero unexpected statuses, signals, timeouts and failed
assertions fail the check. The comparison normalizes only the illustrative
root. Signal handling, publication races, broader rule heuristics, optional
programmatic arguments and cross-platform behavior are outside this docs check.
The owner has yet to identify separate product source. Tests do not certify
security.
