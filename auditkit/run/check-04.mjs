#!/usr/bin/env node
// Check for kit-repair-04 target "run": runs the runner's unit tests and the
// run-002..009 regressions (real default stages plus lifecycle/failure
// injection) in bounded child processes, with disposable fixtures under
// test/scratch and an absolute writable TMPDIR, and checks the ledger.
// Exits 0 only when every suite passes with the expected minimum test count.
//
//   node auditkit/run/check-04.mjs
//
// Tests do not certify security.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const failures = [];
const say = (m) => process.stdout.write(`${m}\n`);

function scratchDir() {
  for (const base of [path.join(repo, 'test', 'scratch'), tmpdir()]) {
    try {
      mkdirSync(base, { recursive: true });
      accessSync(base, constants.W_OK);
      return mkdtempSync(path.join(path.resolve(base), 'run-check-04-'));
    } catch { /* try next */ }
  }
  throw new Error('no writable scratch folder (test/scratch or OS temp)');
}

const scratch = scratchDir();
const tmp = path.join(scratch, 'tmp');
mkdirSync(tmp, { recursive: true });
const env = { PATH: process.env.PATH ?? '', TMPDIR: tmp, TMP: tmp, TEMP: tmp, AUDITKIT_RUN_SCRATCH: path.join(scratch, 'fixtures') };

function suite(file, minTests) {
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', path.join(here, file)], {
    cwd: repo, env, encoding: 'utf8', timeout: 240_000, maxBuffer: 32 * 1024 * 1024,
  });
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  const num = (k) => Number((new RegExp(`^# ${k} (\\d+)$`, 'm').exec(out) ?? [])[1] ?? NaN);
  const tests = num('tests'), pass = num('pass'), fail = num('fail'), cancelled = num('cancelled'), skipped = num('skipped');
  const ok = r.status === 0 && fail === 0 && cancelled === 0 && skipped === 0 && pass === tests && tests >= minTests;
  say(`${ok ? 'ok' : 'FAIL'} ${file}: exit ${r.status}${r.signal ? ` signal ${r.signal}` : ''}, tests ${tests}, pass ${pass}, fail ${fail}, cancelled ${cancelled}, skipped ${skipped} (min ${minTests})`);
  if (!ok) {
    const notOk = out.split('\n').filter((l) => /^\s*not ok |error:|AssertionError|expected|actual/.test(l)).slice(0, 40);
    say(notOk.join('\n'));
    failures.push(file);
  }
}

suite('run.test.mjs', 14);
suite('regression-04.test.mjs', 16);

// Ledger present and covering every ID.
const ledger = path.join(here, 'REVIEW-04.md');
if (!existsSync(ledger)) {
  say('FAIL REVIEW-04.md missing');
  failures.push('REVIEW-04.md');
} else {
  const text = readFileSync(ledger, 'utf8');
  const missing = ['run-002', 'run-003', 'run-004', 'run-005', 'run-006', 'run-007', 'run-008', 'run-009',
    'docs-runner-output-inside-target'].filter((id) => !text.includes(id));
  if (missing.length) { say(`FAIL REVIEW-04.md lacks ${missing.join(', ')}`); failures.push('REVIEW-04.md'); }
  else say('ok REVIEW-04.md lists run-002..run-009 and docs-runner-output-inside-target');
}

say(failures.length ? `check-04: FAILED (${failures.join(', ')})` : 'check-04: all checks passed (tests do not certify security)');
process.exitCode = failures.length ? 1 : 0;
