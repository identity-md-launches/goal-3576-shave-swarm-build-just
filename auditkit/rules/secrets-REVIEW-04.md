# Secrets rule pack: review ledger 04 (kit-repair-04 / rules-secrets)

- Base revision: `c110997affec351959a950f41cb68ff7f0a59adf`
- Scope: `auditkit/rules/secrets.mjs`, `auditkit/rules/secrets.test.mjs`,
  `auditkit/rules/fixtures/secrets/**`, this file.
- Source of IDs: kit-review-03, target rules-secrets, IDs `rules-secrets-01` .. `09`.
- Check: `node auditkit/rules/fixtures/secrets/check-04.mjs` (run from the repository root).
- All samples are generated inert strings (`fake-fixture-password`, 64 zeros, and so on).
  The check uses no real key or credential.
- These tests pin the current behavior on the listed samples. They do not certify that the pack
  finds secrets, and a clean scan does not mean the code has no secrets.

States: **fixed** (changed here and tested), **mitigated** (partly addressed here or documented
here, with the rest owned elsewhere), **open** (known limitation, not changed), **delegated**
(owned by another target, not fixed here), **unverified** (not checked here).

## Coverage and output sensitivity (relates to 09)

The pack uses bounded heuristics based on names and shapes. It finds:

- assignments of nonempty quoted literals to names containing `password`/`passwd`/`passphrase`/`pwd`,
  `api_key`, or `access`/`auth`/`bearer`/`refresh` + `token`;
- 64-hex values assigned to `*private|signing|secret|wallet|deployer*_key` or to a bare `key`;
- PEM private-key headers (plain, RSA, DSA, EC, OPENSSH, ENCRYPTED);
- URLs with a nonempty `user:password@host` authority.

Coverage is incomplete. It misses other names, unquoted, typed or Go `:=` assignments, template-literal
values, provider-specific tokens, `Authorization: Bearer` headers and PGP armor. Findings include
the matched line as an excerpt (up to 200 characters), so the findings JSON and any report built from
it may themselves contain secret material. Treat that output as sensitive and do not publish it
without redaction. This text is also kept as a header comment in `secrets.mjs`. The README and
`docs/` belong to the docs target.

## Ledger

| ID | Severity | Baseline location | Observed (baseline) | Expected | Change here | State |
|----|----------|-------------------|---------------------|----------|-------------|-------|
| rules-secrets-01 | medium | `auditkit/scan/scan.mjs:111` (`excerpt: line.trim().slice(0, 200)`) | Findings carry the raw line, including the secret value | Redact excerpts or warn that output is sensitive | Output sensitivity documented here and in the `secrets.mjs` header. Redaction is not implemented | delegated (scan-core / report), mitigated by documentation |
| rules-secrets-02 | low | `auditkit/scan/scan.mjs:23-24` (loads every `*.mjs` in `rules/`) | Default rule discovery also imports `secrets.test.mjs` (and other `*.test.mjs`) as rule packs | Discovery skips test files | None. The scanner owns this | delegated (scan-core), open here |
| rules-secrets-03 | low | `auditkit/rules/secrets.mjs:5` (`\|key)` alternative) | Bare `key = 0x<64 hex>` fires as high, even when it may be a storage slot or hash | Documented precision tradeoff | Positive (`key = 0x00..`) and near miss (`slot = 0x00..`, `KEY_SLOT = 0x00..`) pinned in check-04 | open (documented heuristic) |
| rules-secrets-04 | medium | `auditkit/rules/secrets.mjs:4-6,18-23` | Misses `PRIVATE_KEY_1=`, `privateKeyHex`, TS `privateKey: string =` and `new Wallet("0x..")` | Documented limitation | Positive (`PRIVATE_KEY=0x..`) and four near misses pinned | open (documented heuristic) |
| rules-secrets-05 | medium | `auditkit/rules/secrets.mjs:2,9-11` (`nameEnd`, `literalAssignment`) | Misses Go `:=`, unquoted values, backtick templates and typed declarations. `"${DB_PASSWORD}"` and `"{{ db_password }}"` placeholders are false positives | Documented limitation | Positive, two placeholder false positives and five near misses pinned | open (documented heuristic) |
| rules-secrets-06 | medium | `auditkit/rules/secrets.mjs:55` (`url-credentials` host lookahead) | The host boundary misses a closing backtick, `]` and `}`, so URL text in template literals, arrays and brace forms is not reported | These delimiters end the host | Lookahead is now `(?=[:/?#\s"'<>),;\]}\x60]\|$)` (line 63 after the header comment). Regressions cover template, array and brace forms, plus near misses for empty password and malformed URLs | **fixed** |
| rules-secrets-06a (new, found by the bounded long-input check) | medium | `auditkit/rules/secrets.mjs:55` (`\b[a-z][a-z0-9+.-]*`) | Matching time is quadratic: a 200 000-character `a.a.a...` line took about 20 s (`\b` starts a scheme attempt after every `.`) | Linear time per line | Scheme start is now `(?<![\w+.-])`, so a scheme begins only at the start of a scheme-character run. The same line now takes under 5 ms. Side effect: `1.https://u:p@h` and `_https://u:p@h` no longer match (the second never did); both are pinned as near misses | **fixed** |
| rules-secrets-07 | low | `auditkit/rules/secrets.mjs:31` (`pem-private-key`) | `BEGIN PGP PRIVATE KEY BLOCK` is not detected | Documented limitation | Near miss pinned, OPENSSH positive pinned | open (unsupported format) |
| rules-secrets-08 | medium | `auditkit/rules/secrets.mjs:63` (`hardcoded-access-token`) | Misses generic `token`, provider names (`githubToken`, `SLACK_BOT_TOKEN`) and `Authorization: "Bearer ..."` | Documented limitation | Positives (`authToken`, `bearer_token`) and four near misses pinned | open (documented heuristic) |
| rules-secrets-09 | low | `auditkit/README.md` (no secrets-pack coverage text at base) | Docs do not say that coverage is name-based and incomplete, or that output is sensitive | Docs describe both | Text supplied above and in the `secrets.mjs` header. The README and `docs/` changes belong to the docs target | delegated (docs), mitigated here |

Baseline line numbers refer to `c110997`. Rule lines moved down by 8 because of the new header
comment.

## Precision policy

No name list and no 64-hex rule was broadened. Bare names (`token`, `secret`) and every 64-hex
string would raise high alerts with poor precision. Broadening needs a documented precision policy,
for example a lower severity or entropy and context checks. That decision is out of scope here.

## Intentional overlaps

The pairwise run over the full pack (each rule on every sample of every rule) finds no overlap among
the shipped samples. One overlap is intentional and pinned: `password = "postgresql://user:pass@host"`
fires both `hardcoded-password` and `url-credentials`, because both describe the same exposure.

## Checks (all run on this change)

| Command | Exit | Summary |
|---------|------|---------|
| `node auditkit/rules/fixtures/secrets/check-04.mjs` | 0 | 13/13 checks: 06 baseline reproduction, positives and near misses; positive/near-miss cases for 03, 04, 05, 07 and 08; quote boundaries; all rule pairs on the full pack; 200 000-character adversarial lines under 1000 ms per rule; disposable temp fixture scanned line by line; child `node --test` with an absolute TMPDIR |
| same check with the 06 lookahead reverted | 1 | 4 failures, which shows that failures propagate |
| `node --test auditkit/rules/secrets.test.mjs` | 0 | 8/8, including the URL regressions in `samples.mjs` and the linear-time test |
| `node --test auditkit/rules/*.test.mjs` | 0 | 47/47 |
| `node --test auditkit/scan/scan.test.mjs` | 0 | 7/7 |

## Remaining limitations

- `https://u:p@host${path}` inside a template literal (host followed by `$`) is still not
  reported. Only backtick, `]` and `}` were added, as specified.
- A user or password made entirely of `${...}` placeholders (for example `https://${u}:${p}@host`)
  still fires. This is a false positive, recorded but not changed.
- The scanner tests lines one by one. Secrets split across lines are not seen.
- Timing bounds depend on the machine. The per-rule bound is generous: 1000 ms against about 5 ms
  observed.
