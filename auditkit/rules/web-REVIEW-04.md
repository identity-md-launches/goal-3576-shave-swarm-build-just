# Web rules review 04

Baseline revision `c110997affec351959a950f41cb68ff7f0a59adf`. Severity below is the severity of the associated shipped rule. The baseline cases in the table were evaluated against the whole web pack with generated source strings.

| Review ID | Severity | Baseline path and line | Observed and expected behavior | Change and check | State |
| --- | --- | --- | --- | --- | --- |
| rules-web-shell-regex-exec-fp | high | `auditkit/rules/web.mjs:30` | `re.exec(prefix+s)` emitted a shell finding. This call should produce no finding. | The pattern recognizes bare `exec` and `execSync` and explicit `child_process` and `cp` receivers. Tests cover each supported form and other receivers, including whitespace around the dot. | fixed |
| rules-web-postmessage-nested-payload | medium | `auditkit/rules/web.mjs:5,87` | `w.postMessage({a:{b:1}}, '*')` and `w.postMessage(f(g(x)), '*')` emitted no finding. Both should emit a wildcard target-origin finding. | Two balanced payload delimiter levels are supported. Tests cover both calls, mixed delimiters, direct and options-object origins, restrictive origins, and the depth cutoff. | fixed |
| rules-web-cors-nested-braces | medium | `auditkit/rules/web.mjs:96` | `cors({methods:{a:1},origin:'*'})` emitted no finding. The top-level wildcard should emit a finding. | The pattern skips preceding top-level properties with up to two balanced value delimiter levels. Tests cover the reported call, restrictive origins, and a nested wildcard property alongside a restrictive top-level origin. | fixed |
| rules-web-approve-call-in-spender | medium | `auditkit/rules/web.mjs:104` | `token.approve(getSpender(a,b),MaxUint256)` and `writeContract({args:[spender,MaxUint256],functionName:'approve'})` emitted no finding. Both express maximum approval. | Baseline reproduced. The comma in the spender call and the order of object properties remain heuristic limitations. | open |
| rules-web-math-random-token-names | medium | `auditkit/rules/web.mjs:54` | `const token=Math.random(), uuid=Math.random(), salt=Math.random()` emitted no finding. These names can warrant review when the values are security-sensitive. | Baseline reproduced. The pattern recognizes ID, key and nonce names. | open |
| rules-web-comments-and-strings-match | high for the examples | `auditkit/rules/web.mjs:14` | `// eval(source)` and `const note = 'eval(source)'` both emitted an eval finding. Neither executes eval. | Baseline reproduced. The pack matches line text without tokenizing comments and strings. | open |
| rules-web-insert-adjacent-bracket-and-eval-forms | medium for HTML, high for eval and new Function | `auditkit/rules/web.mjs:14,22,120` | `element['insertAdjacentHTML']('beforeend', markup)`, `window['eval'](source)`, `(0, eval)(source)`, `Function(source)`, `setTimeout('work()', 100)` and `setInterval('work()', 100)` emitted no findings. These forms can still insert HTML or evaluate strings as code. | Baseline reproduced. These call forms remain outside coverage. | open |
| rules-web-plain-http-scope | medium | `auditkit/rules/web.mjs:78` | `const ns='http://www.w3.org/2000/svg'` emitted a plain HTTP finding. The SVG namespace URI identifies a namespace and requires no HTTP connection. | Baseline reproduced. Endpoint and namespace context are unresolved. | open |
| rules-web-language-ext-mts-cts | n/a | `auditkit/inventory/inventory.mjs:43–49`, `auditkit/scan/scan.mjs:8–10` | The baseline extension maps omit `.mts` and `.cts`. Classification belongs to inventory and scan. | Outside the web check. | unverified |
| rules-web-default-rules-dir-loads-tests | n/a | `auditkit/scan/scan.mjs:19–23` | The baseline enumeration accepts `.mjs` entries, including test filenames. The scanner owns exclusion of tests from default rules discovery. | Outside the web check. | unverified |

The nesting bound applies on a single line and starts within the first `postMessage` argument or within a CORS options property value, excluding the enclosing CORS options object. The patterns recognize balanced parentheses, brackets and braces plus quoted spans with escapes. Template literals are treated as quoted spans. JavaScript comments, regex literals and template expressions can affect matching. The shell pattern recognizes receiver spellings from the line and cannot resolve import aliases or bindings.

## Check evidence

`node auditkit/rules/fixtures/web/check-04.mjs` exited 0 on Node.js 24.21.0. It ran `node --test auditkit/rules/web.test.mjs` (19 passing tests), preserving a detectable and a benign case for every shipped ID against the whole pack. Each timing subprocess checks the three revised rules on generated near misses and has a five-second wall-clock timeout. Child failures propagate. The driver creates a disposable absolute `TMPDIR` under `test/scratch/`.

| Generated near miss | 100,000 characters | 1,000,000 characters |
| --- | ---: | ---: |
| Non-shell receiver, concatenated argument | 0.29 ms | 2.18 ms |
| Supported shell receiver, argument without concatenation | 0.76 ms | 7.32 ms |
| Nested postMessage object, restrictive origin | 4.35 ms | 25.51 ms |
| Nested postMessage calls, quoted payload and restrictive origin | 2.52 ms | 19.55 ms |
| Nested CORS object, restrictive origin | 1.97 ms | 13.23 ms |
| Nested CORS object, unterminated quoted value | 2.07 ms | 21.86 ms |

Timings describe one run on the listed inputs. The tests do not certify security.
