// check-04: Solidity pack regressions + bounded growth benchmark.
// Usage: node auditkit/rules/fixtures/solidity/check-04.mjs [--pack <path>] [--sizes 2000,4000]
// Each benchmark case runs in an isolated child with a timeout; failures and timeouts exit non-zero.
// Timings are recorded, not asserted to a tight bound: the only hard limit is the per-child timeout.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const self = fileURLToPath(import.meta.url);
const UNITS = ['require(', 'a.delegatecall{', 'keccak256(', 'a.send(', 'a.approve(', 'function init() ', 'keccak256(abi.encodePacked('];

if (process.argv[2] === '--child') {
  const [, , , packPath, ui, n] = process.argv;
  const { default: rules } = await import(pathToFileURL(packPath).href);
  const line = UNITS[Number(ui)].repeat(Number(n));
  const per = {};
  let worst = 0;
  for (const r of rules) {
    const t0 = process.hrtime.bigint();
    r.pattern.test(line);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    per[r.id] = Math.round(ms * 100) / 100;
    worst = Math.max(worst, ms);
  }
  console.log(JSON.stringify({ chars: line.length, worstMs: Math.round(worst * 100) / 100, per }));
  process.exit(0);
}

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const pack = resolve(arg('--pack', resolve(here, '..', '..', 'solidity.mjs')));
const sizes = arg('--sizes', '1000,2000,4000,8000').split(',').map(Number);
const tmp = mkdtempSync(resolve(tmpdir(), 'check04-'));
const env = { ...process.env, TMPDIR: tmp };
let failed = 0;
const fail = (m) => { failed++; console.error('FAIL: ' + m); };

try {
  // 1. whole pack suite (includes the new regressions), bounded.
  const suite = spawnSync(process.execPath, ['--test', resolve(here, '..', '..', 'solidity.test.mjs')], { env, encoding: 'utf8', timeout: 120000 });
  const tail = (suite.stdout || '').split('\n').filter((l) => /^ℹ (tests|pass|fail)/.test(l)).join(' ');
  console.log(`suite exit=${suite.status} ${tail}`);
  if (suite.status !== 0) { fail('pack suite'); console.error((suite.stdout || '').slice(-3000), suite.stderr || ''); }

  // 2. growth benchmark: isolated children, one per unit and size.
  for (let u = 0; u < UNITS.length; u++) {
    const row = [];
    for (const n of sizes) {
      const c = spawnSync(process.execPath, [self, '--child', pack, String(u), String(n)], { env, encoding: 'utf8', timeout: 20000 });
      if (c.error || c.status !== 0) { row.push(`n=${n}: ${c.error ? 'TIMEOUT/ERR' : 'exit ' + c.status}`); fail(`unit ${JSON.stringify(UNITS[u])} n=${n}`); break; }
      const r = JSON.parse(c.stdout);
      row.push(`n=${n} chars=${r.chars} worstMs=${r.worstMs}`);
    }
    console.log(`${JSON.stringify(UNITS[u])}: ${row.join(' | ')}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
if (failed) { console.error(`check-04: ${failed} failure(s)`); process.exit(1); }
console.log('check-04: ok');
