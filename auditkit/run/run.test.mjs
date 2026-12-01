import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, parseArgs, UsageError, DEFAULT_SCRIPTS } from './run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const stages = path.join(here, 'fixtures', 'stages');
const project = path.join(here, 'fixtures', 'project');
const scripts = {
  inventory: path.join(stages, 'inventory.mjs'),
  scan: path.join(stages, 'scan.mjs'),
  report: path.join(stages, 'report.mjs'),
};

function setup(statuses = {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'auditkit-run-'));
  const logFile = path.join(tmp, 'calls.log');
  writeFileSync(logFile, '');
  const env = { ...process.env, AUDITKIT_RUN_LOG: logFile };
  for (const [k, v] of Object.entries(statuses)) env[`AUDITKIT_RUN_${k.toUpperCase()}_STATUS`] = String(v);
  const calls = () => readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { tmp, env, calls };
}
const quiet = { stdio: 'ignore', log: () => {} };

test('runs inventory, scan, report in order with the right arguments', async () => {
  const { tmp, env, calls } = setup();
  const out = path.join(tmp, 'out');
  const r = await run(project, { out, skip: ['vendor', 'build'], failOn: 'medium', scripts, env, ...quiet });
  assert.equal(r.status, 0);
  const c = calls();
  assert.deepEqual(c.map((x) => x.name), ['inventory', 'scan', 'report']);
  const inv = path.join(out, 'inventory.json');
  const fnd = path.join(out, 'findings.json');
  const rep = path.join(out, 'AUDIT-REPORT.md');
  // Stages write into a fresh staging folder inside out; files are published after all succeed.
  const staging = path.dirname(c[0].args[2]);
  assert.equal(path.dirname(staging), out);
  assert.match(path.basename(staging), /^\.auditkit-run-staging-/);
  const sInv = path.join(staging, 'inventory.json');
  const sFnd = path.join(staging, 'findings.json');
  const sRep = path.join(staging, 'AUDIT-REPORT.md');
  assert.deepEqual(c[0].args, [project, '--out', sInv, '--skip', 'vendor', '--skip', 'build']);
  assert.deepEqual(c[1].args, [project, '--out', sFnd, '--skip', 'vendor', '--skip', 'build', '--fail-on', 'medium']);
  assert.deepEqual(c[2].args, ['--inventory', sInv, '--findings', sFnd, '--out', sRep]);
  assert.ok(!existsSync(staging), 'staging folder removed');
  assert.ok(existsSync(path.join(out, '.auditkit-run.json')), 'ownership marker written');
  for (const f of [inv, fnd, rep]) assert.ok(existsSync(f), f);
  assert.deepEqual(r.files, { inventory: inv, findings: fnd, report: rep });
});

test('omits --fail-on and --skip when not given; default out is audit-out under cwd', async () => {
  const { tmp, env, calls } = setup();
  const r = await run(project, { cwd: tmp, scripts, env, ...quiet });
  assert.equal(r.status, 0);
  const a = calls()[1].args;
  assert.equal(a.length, 3);
  assert.equal(a[0], project);
  assert.equal(path.dirname(path.dirname(a[2])), path.join(tmp, 'audit-out'));
  assert.equal(path.basename(a[2]), 'findings.json');
  assert.ok(existsSync(path.join(tmp, 'audit-out', 'AUDIT-REPORT.md')));
});

test('resolves a relative dir and out against cwd', async () => {
  const { tmp, env, calls } = setup();
  const r = await run('fixtures/project', { cwd: here, out: path.relative(here, path.join(tmp, 'o')), scripts, env, ...quiet });
  assert.equal(r.status, 0);
  assert.equal(calls()[0].args[0], project);
  assert.ok(existsSync(path.join(tmp, 'o', 'inventory.json')));
});

test('ends with the scan status 1 after still writing the report', async () => {
  const { tmp, env, calls } = setup({ scan: 1 });
  const r = await run(project, { out: path.join(tmp, 'o'), failOn: 'low', scripts, env, ...quiet });
  assert.equal(r.status, 1);
  assert.deepEqual(calls().map((x) => x.name), ['inventory', 'scan', 'report']);
  assert.deepEqual(r.stages.map((s) => s.status), [0, 1, 0]);
});

for (const [name, expected] of [['inventory', ['inventory']], ['scan', ['inventory', 'scan']], ['report', ['inventory', 'scan', 'report']]]) {
  test(`stops when ${name} ends with status 2`, async () => {
    const { tmp, env, calls } = setup({ [name]: 2 });
    const r = await run(project, { out: path.join(tmp, 'o'), scripts, env, ...quiet });
    assert.equal(r.status, 2);
    assert.deepEqual(calls().map((x) => x.name), expected);
  });
}

test('a stage ending with an unexpected status stops with 2', async () => {
  const { tmp, env, calls } = setup({ inventory: 3 });
  const r = await run(project, { out: path.join(tmp, 'o'), scripts, env, ...quiet });
  assert.equal(r.status, 2);
  assert.deepEqual(calls().map((x) => x.name), ['inventory']);
});

test('a missing stage script stops with 2', async () => {
  const { tmp, env } = setup();
  const r = await run(project, { out: path.join(tmp, 'o'), scripts: { ...scripts, scan: path.join(tmp, 'nope.mjs') }, env, ...quiet });
  assert.equal(r.status, 2);
  assert.deepEqual(r.stages, []);
});

test('a scan that exits 1 without writing findings.json stops with 2', async () => {
  const { tmp, env, calls } = setup({ scan: 1 });
  env.AUDITKIT_RUN_SCAN_NOWRITE = '1';
  const out = path.join(tmp, 'o');
  await run(project, { out, scripts, env: { ...env, AUDITKIT_RUN_SCAN_STATUS: '0', AUDITKIT_RUN_SCAN_NOWRITE: '' }, ...quiet });
  assert.ok(existsSync(path.join(out, 'findings.json')));
  const r = await run(project, { out, scripts, env, ...quiet });
  assert.equal(r.status, 2, 'stale findings.json from the earlier run must not count');
  assert.deepEqual(calls().slice(-2).map((x) => x.name), ['inventory', 'scan']);
});

test('an unreadable dir or bad --fail-on is status 2 without running stages', async () => {
  const { tmp, env, calls } = setup();
  let r = await run(path.join(tmp, 'missing'), { out: path.join(tmp, 'o'), scripts, env, ...quiet });
  assert.equal(r.status, 2);
  r = await run(path.join(project, 'README.md'), { out: path.join(tmp, 'o'), scripts, env, ...quiet });
  assert.equal(r.status, 2);
  r = await run(project, { out: path.join(tmp, 'o'), failOn: 'critical', scripts, env, ...quiet });
  assert.equal(r.status, 2);
  r = await run('', { scripts, env, ...quiet });
  assert.equal(r.status, 2);
  assert.equal(calls().length, 0);
});

test('parseArgs', () => {
  assert.deepEqual(parseArgs(['p']), { dir: 'p', out: 'audit-out', skip: [], failOn: undefined });
  assert.deepEqual(parseArgs(['--skip', 'a', 'p', '--out', 'o', '--skip=b', '--fail-on', 'high']),
    { dir: 'p', out: 'o', skip: ['a', 'b'], failOn: 'high' });
  assert.deepEqual(parseArgs(['--out', 'o', '--', '-dash']), { dir: '-dash', out: 'o', skip: [], failOn: undefined });
  for (const bad of [[], ['p', 'q'], ['p', '--bogus'], ['p', '--out'], ['p', '--fail-on', 'x'], ['p', '--skip'],
    ['p', '--out='], ['p', '--skip='], ['p', '--fail-on='], ['p', '--out', ''], ['p', '--out', '--skip', 'x'],
    ['--', 'a', 'b'], ['-dash']]) {
    assert.throws(() => parseArgs(bad), UsageError, JSON.stringify(bad));
  }
});

test('default stage scripts sit beside run in auditkit/', () => {
  const kit = path.dirname(here);
  assert.equal(DEFAULT_SCRIPTS.inventory, path.join(kit, 'inventory', 'inventory.mjs'));
  assert.equal(DEFAULT_SCRIPTS.scan, path.join(kit, 'scan', 'scan.mjs'));
  assert.equal(DEFAULT_SCRIPTS.report, path.join(kit, 'report', 'report.mjs'));
});

test('CLI: usage errors exit 2', () => {
  const cli = path.join(here, 'run.mjs');
  for (const args of [[], ['a', 'b'], ['x', '--nope'], [project, '--fail-on', 'bad']]) {
    const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2, JSON.stringify(args));
    assert.match(r.stderr, /auditkit run:/);
  }
  const tmp = mkdtempSync(path.join(tmpdir(), 'auditkit-run-'));
  const r = spawnSync(process.execPath, [cli, path.join(tmp, 'missing')], { encoding: 'utf8' });
  assert.equal(r.status, 2);
});
