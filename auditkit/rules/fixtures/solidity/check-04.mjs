// check-04: Solidity pack regressions + bounded growth benchmark (kit-repair-04 / rules-solidity).
// Usage (from the repository root): node auditkit/rules/fixtures/solidity/check-04.mjs [--pack <path>] [--sizes 1000,2000]
//
// 1. Runs the whole pack suite (auditkit/rules/solidity.test.mjs, which holds the kit-repair-04 regressions and
//    pinned limits) in one bounded child process.
// 2. Runs one isolated, bounded child per growth unit and size, and records line size and worst single-rule time.
// 3. Self-test: a child that must fail (missing pack) has to be reported as a failure, so failures propagate.
//
// Children get a minimal environment: only TMP/TEMP/TMPDIR, set to a fresh absolute writable directory that is
// removed afterwards. Nothing else of the host environment is passed on or printed; printed paths are relative.
// Timings are recorded, never asserted to a tight bound: the only hard limit is the per-child timeout.
// Any failure, timeout or unparsable child output exits 1. Passing does not certify security.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, accessSync, constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const self = fileURLToPath(import.meta.url);
const root = resolve(here, '..', '..', '..', '..');
const UNITS = ['require(', 'a.delegatecall{', 'keccak256(', 'a.send(', 'a.approve(', 'function init() ', 'keccak256(abi.encodePacked('];

if (process.argv[2] === '--child') {
  const [, , , packPath, ui, n] = process.argv;
  const { default: rules } = await import(pathToFileURL(packPath).href);
  const line = UNITS[Number(ui)].repeat(Number(n));
  let worst = 0;
  let worstId = '';
  for (const r of rules) {
    const t0 = process.hrtime.bigint();
    r.pattern.test(line);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (ms >= worst) { worst = ms; worstId = r.id; }
  }
  console.log(JSON.stringify({ chars: line.length, worstMs: Math.round(worst * 100) / 100, worstId }));
  process.exit(0);
}

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const pack = resolve(arg('--pack', resolve(here, '..', '..', 'solidity.mjs')));
const sizes = arg('--sizes', '1000,2000,4000,8000').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
const CHILD_MS = 20000;
const SUITE_MS = 120000;

// Fresh absolute writable temp dir: OS temp first, then a directory inside the checkout.
function makeTmp() {
  const bases = [];
  try { const t = tmpdir(); if (t && isAbsolute(t)) bases.push(t); } catch { /* ignore */ }
  bases.push(resolve(root, 'test', 'scratch'), here);
  for (const b of bases) {
    try {
      mkdirSync(b, { recursive: true });
      const d = mkdtempSync(resolve(b, 'check04-'));
      accessSync(d, constants.W_OK);
      return d;
    } catch { /* try next */ }
  }
  throw new Error('no writable temp directory');
}

const tmp = makeTmp();
const env = { TMPDIR: tmp, TMP: tmp, TEMP: tmp };
const clean = (s) => String(s || '').split(tmp).join('$TMP').split(root).join('.');
let failed = 0;
const fail = (m) => { failed++; console.error('FAIL: ' + clean(m)); };
const run = (args, timeout) => spawnSync(process.execPath, args, { env, cwd: root, encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024 });

try {
  // 1. Whole pack suite. Executing the test file directly runs node:test in that child; it exits non-zero on failure.
  const suite = run([resolve(here, '..', '..', 'solidity.test.mjs')], SUITE_MS);
  const out = suite.stdout || '';
  const num = (k) => { const m = out.match(new RegExp(`^(?:ℹ|#) ${k} (\\d+)`, 'm')); return m ? Number(m[1]) : NaN; };
  const tests = num('tests'); const pass = num('pass'); const bad = num('fail');
  console.log(`suite: exit=${suite.status}${suite.error ? ' error=' + suite.error.code : ''} tests=${tests} pass=${pass} fail=${bad}`);
  if (suite.error || suite.status !== 0 || !(tests > 0) || bad !== 0 || pass !== tests) {
    fail('pack suite');
    const lines = out.split('\n').filter((l) => /not ok|✖|AssertionError|should (not )?report|expected|actual/i.test(l)).slice(0, 40);
    console.error(clean(lines.join('\n')));
    console.error(clean((suite.stderr || '').slice(-1500)));
  }

  // 2. Growth benchmark: isolated children, one per unit and size.
  for (let u = 0; u < UNITS.length; u++) {
    const row = [];
    for (const n of sizes) {
      const c = run([self, '--child', pack, String(u), String(n)], CHILD_MS);
      let r = null;
      if (!c.error && c.status === 0) { try { r = JSON.parse(c.stdout.trim().split('\n').pop()); } catch { r = null; } }
      if (!r || typeof r.chars !== 'number') {
        row.push(`n=${n}: ${c.error ? (c.error.code === 'ETIMEDOUT' ? `TIMEOUT>${CHILD_MS}ms` : 'ERROR ' + c.error.code) : c.status !== 0 ? 'exit ' + c.status : 'bad output'}`);
        fail(`unit ${JSON.stringify(UNITS[u])} n=${n}`);
        break;
      }
      row.push(`n=${n} chars=${r.chars} worstMs=${r.worstMs}`);
    }
    console.log(`${JSON.stringify(UNITS[u])}: ${row.join(' | ')}`);
  }

  // 3. Failure propagation self-test: a child on a missing pack must not be treated as success.
  const bogus = run([self, '--child', resolve(tmp, 'missing-pack.mjs'), '0', '1'], CHILD_MS);
  if (!bogus.error && bogus.status === 0) fail('self-test: failing child was not detected');
  else console.log('self-test: failing child detected (non-zero exit)');
} catch (e) {
  fail('harness error: ' + (e && e.message));
} finally {
  try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
}
if (failed) { console.error(`check-04: ${failed} failure(s)`); process.exit(1); }
console.log('check-04: ok');
