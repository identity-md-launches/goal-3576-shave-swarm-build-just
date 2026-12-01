// Regression tests for kit-review-03 run-002..009 (see REVIEW-04.md).
// Real default stages are used for exit-status, threshold, skip and
// default-output behaviour; substitute stages (fixtures/stages) only for
// lifecycle and failure injection.
//
// AUDITKIT_RUN_UNDER_TEST may name another run.mjs (e.g. the baseline) to
// reproduce the original failures. AUDITKIT_RUN_SCRATCH names the disposable
// folder fixtures are created in (default <repo>/test/scratch/run-04).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const CLI = path.resolve(process.env.AUDITKIT_RUN_UNDER_TEST || path.join(here, 'run.mjs'));
const stagesDir = path.join(here, 'fixtures', 'stages');
const subs = {
  inventory: path.join(stagesDir, 'inventory.mjs'),
  scan: path.join(stagesDir, 'scan.mjs'),
  report: path.join(stagesDir, 'report.mjs'),
};
const scratchBase = path.resolve(process.env.AUDITKIT_RUN_SCRATCH || path.join(repo, 'test', 'scratch', 'run-04'));
mkdirSync(scratchBase, { recursive: true });
const TIMEOUT = 60_000;

const fresh = (label) => mkdtempSync(path.join(scratchBase, `${label}-`));
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const childEnv = (extra = {}) => {
  const env = { PATH: process.env.PATH ?? '', TMPDIR: process.env.TMPDIR || scratchBase, ...extra };
  return env;
};
const stripWarnings = (s) => s.split('\n')
  .filter((l) => !/^\(node:\d+\) \[?\w*/.test(l) && !/^\(Use `node --trace-warnings/.test(l)).join('\n').trim();

function cli(args, { cwd, env } = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: cwd ?? repo, env: env ?? childEnv(), encoding: 'utf8', timeout: TIMEOUT });
  if (r.error) throw r.error;
  return r;
}

/** Run the CLI's run() with substitute stages through the harness (signals forwarded). */
function harness(cfg, env) {
  const h = path.join(stagesDir, 'harness.mjs');
  const src = readFileSync(h, 'utf8');
  // When testing another run.mjs, point the harness at it.
  let script = h;
  if (process.env.AUDITKIT_RUN_UNDER_TEST) {
    const dir = fresh('harness');
    script = path.join(dir, 'harness.mjs');
    writeFileSync(script, src.replace("'../../run.mjs'", JSON.stringify(pathToUrl(CLI))));
  }
  return spawn(process.execPath, [script, JSON.stringify({ scripts: subs, stdio: 'ignore', ...cfg })],
    { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
}
const pathToUrl = (p) => new URL(`file://${p}`).href;
const waitExit = (child) => new Promise((resolve) => {
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
});
function runHarness(cfg, env) { return waitExit(harness(cfg, env)); }

function project(dir, files) {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}
const CLEAN = { 'src/ok.js': 'export const add = (a, b) => a + b;\n', 'README.md': '# clean\n' };
const FLAWED = {
  'src/Token.sol': '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Token { function f() external { require(tx.origin == msg.sender); } }\n',
  'src/app.js': 'export const x = eval("1");\n',
};
const PEM_NAME = '-----BEGIN RSA PRIVATE KEY-----.txt';
const snapshot = (dir) => {
  const out = {};
  const walk = (d, rel) => {
    for (const n of readdirSync(d)) {
      const p = path.join(d, n), r = rel ? `${rel}/${n}` : n;
      const st = lstatSync(p);
      if (st.isSymbolicLink()) out[r] = 'link';
      else if (st.isDirectory()) walk(p, r);
      else out[r] = sha(p);
    }
  };
  walk(dir, '');
  return out;
};
const ownedOutputs = (out) => ['inventory.json', 'findings.json', 'AUDIT-REPORT.md'].every((f) => existsSync(path.join(out, f)));
const noStaging = (out) => !existsSync(out) || readdirSync(out).every((n) => !n.startsWith('.auditkit-run-staging-'));

// ---------------------------------------------------------------- real stages

test('real stages: clean project exits 0 at every threshold with empty stdout and a report', { timeout: TIMEOUT }, () => {
  const base = fresh('clean');
  const root = project(path.join(base, 'proj ect'), CLEAN);
  for (const t of [undefined, 'high', 'medium', 'low', 'info']) {
    const out = path.join(base, `out ${t ?? 'none'}`);
    const r = cli([root, '--out', out, ...(t ? ['--fail-on', t] : [])]);
    assert.equal(r.status, 0, `${t}: ${r.stderr}`);
    assert.equal(r.stdout, '');
    assert.ok(ownedOutputs(out));
    assert.ok(noStaging(out));
  }
});

test('real stages: flawed project gives 1 exactly at thresholds it reaches, report completed on 1', { timeout: TIMEOUT }, () => {
  const base = fresh('flawed');
  const root = project(path.join(base, 'flawed proj'), FLAWED);
  const first = path.join(base, 'o0');
  assert.equal(cli([root, '--out', first]).status, 0, 'no --fail-on is 0');
  const summary = JSON.parse(readFileSync(path.join(first, 'findings.json'), 'utf8')).summary;
  const order = ['high', 'medium', 'low', 'info'];
  assert.ok(order.some((s) => summary[s] > 0), 'fixture must produce findings');
  let saw1 = false;
  for (const t of order) {
    const expected = order.slice(0, order.indexOf(t) + 1).some((s) => summary[s] > 0) ? 1 : 0;
    const out = path.join(base, `o ${t}`);
    const r = cli(['--fail-on', t, '--out', out, root]);
    assert.equal(r.status, expected, `--fail-on ${t}: ${r.stderr}`);
    assert.equal(r.stdout, '');
    assert.ok(ownedOutputs(out), 'report completed');
    assert.match(readFileSync(path.join(out, 'AUDIT-REPORT.md'), 'utf8'), /\S/);
    if (expected === 1) saw1 = true;
  }
  assert.ok(saw1, 'at least one threshold returns 1');
});

test('real stages: errors exit 2 without writing', { timeout: TIMEOUT }, () => {
  const base = fresh('errors');
  const root = project(path.join(base, 'p'), CLEAN);
  const out = path.join(base, 'out');
  for (const args of [[path.join(base, 'missing'), '--out', out], [path.join(root, 'README.md'), '--out', out],
    [root, '--out', out, '--fail-on', 'critical'], [], [root, 'extra']]) {
    const r = cli(args);
    assert.equal(r.status, 2, JSON.stringify(args));
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /auditkit run:/);
  }
  assert.ok(!existsSync(out));
});

test('real stages: default output is <cwd>/audit-out, skipped when inside the target; repeat runs agree', { timeout: TIMEOUT }, () => {
  const base = fresh('default');
  const root = project(path.join(base, 'p q'), { ...FLAWED, ...CLEAN });
  const r1 = cli(['.'], { cwd: root });
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r1.stdout, '');
  const out = path.join(root, 'audit-out');
  assert.ok(ownedOutputs(out));
  const inv1 = JSON.parse(readFileSync(path.join(out, 'inventory.json'), 'utf8'));
  const f1 = JSON.parse(readFileSync(path.join(out, 'findings.json'), 'utf8'));
  const r2 = cli(['.'], { cwd: root });
  assert.equal(r2.status, 0, r2.stderr);
  const inv2 = JSON.parse(readFileSync(path.join(out, 'inventory.json'), 'utf8'));
  const f2 = JSON.parse(readFileSync(path.join(out, 'findings.json'), 'utf8'));
  assert.deepEqual(inv2.totals, inv1.totals, 'repeat-run inventory totals');
  assert.deepEqual(f2.summary, f1.summary, 'repeat-run findings summary');
  assert.ok(!inv2.files.some((f) => f.path.startsWith('audit-out/')));
  assert.ok(!f2.findings.some((f) => f.path.startsWith('audit-out/')));
});

test('run-004: output inside target is skipped by both stages; PEM-named file gives no generated/ finding', { timeout: TIMEOUT }, () => {
  const base = fresh('inside');
  const root = project(path.join(base, 'target'), { ...FLAWED, [`docs/${PEM_NAME}`]: 'just a note\n' });
  const outside = path.join(base, 'outside');
  assert.equal(cli([root, '--out', outside]).status, 0);
  const inside = path.join(root, 'generated');
  const runs = [];
  for (let k = 0; k < 2; k++) {
    const r = cli([root, '--out', inside]);
    assert.equal(r.status, 0, r.stderr);
    runs.push({
      inv: JSON.parse(readFileSync(path.join(inside, 'inventory.json'), 'utf8')),
      fnd: JSON.parse(readFileSync(path.join(inside, 'findings.json'), 'utf8')),
    });
  }
  const invOut = JSON.parse(readFileSync(path.join(outside, 'inventory.json'), 'utf8'));
  const fndOut = JSON.parse(readFileSync(path.join(outside, 'findings.json'), 'utf8'));
  assert.ok(invOut.files.some((f) => f.path.includes('BEGIN RSA PRIVATE KEY')), 'PEM-named file is inventoried');
  for (const { inv, fnd } of runs) {
    assert.ok(!fnd.findings.some((f) => f.path.startsWith('generated/')), 'no finding in generated/');
    assert.ok(!inv.files.some((f) => f.path.startsWith('generated/')), 'generated/ not inventoried');
    assert.deepEqual(inv.totals, invOut.totals, 'in-tree vs out-of-tree inventory totals');
    assert.deepEqual(fnd.summary, fndOut.summary, 'in-tree vs out-of-tree findings summary');
  }
  // Nested output folder: exact relative path, a same-named folder elsewhere is still audited.
  project(root, { 'lib/reports/keep.js': 'export const k = eval("2");\n' });
  const nested = path.join(root, 'build', 'reports');
  assert.equal(cli([root, '--out', nested]).status, 0);
  const inv = JSON.parse(readFileSync(path.join(nested, 'inventory.json'), 'utf8'));
  const fnd = JSON.parse(readFileSync(path.join(nested, 'findings.json'), 'utf8'));
  assert.ok(inv.files.some((f) => f.path === 'lib/reports/keep.js'), 'lib/reports still inventoried');
  assert.ok(fnd.findings.some((f) => f.path === 'lib/reports/keep.js'), 'lib/reports still scanned');
  assert.ok(!inv.files.some((f) => f.path.startsWith('build/reports/')));
});

test('run-008: -- before a dash-prefixed root', { timeout: TIMEOUT }, () => {
  const base = fresh('dash');
  project(path.join(base, '-dash'), CLEAN);
  const r = cli(['--out', 'o', '--', '-dash'], { cwd: base });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(ownedOutputs(path.join(base, 'o')));
});

test('run-007: empty or missing option values are rejected before any write', { timeout: TIMEOUT }, () => {
  const base = fresh('values');
  const root = project(path.join(base, 'p'), CLEAN);
  for (const args of [['--out=', root], [root, '--skip='], [root, '--skip', ''], [root, '--fail-on='],
    [root, '--out', '--skip', 'x'], [root, '--out']]) {
    const r = cli(args, { cwd: base });
    assert.equal(r.status, 2, JSON.stringify(args));
  }
  assert.deepEqual(readdirSync(base), ['p']);
  assert.deepEqual(readdirSync(root).sort(), ['README.md', 'src']);
});

// ------------------------------------------------ ownership and link refusal

test('run-002: unowned reserved files are refused with 2 and keep their bytes', { timeout: TIMEOUT }, async () => {
  for (const name of ['inventory.json', 'findings.json', 'AUDIT-REPORT.md']) {
    const base = fresh('sentinel');
    const root = project(path.join(base, 'p'), CLEAN);
    const out = path.join(base, 'out');
    mkdirSync(out);
    writeFileSync(path.join(out, name), 'SENTINEL do not delete\n');
    const before = snapshot(out);
    const log = path.join(base, 'calls.log');
    const r = await runHarness({ dir: root, out }, childEnv({ AUDITKIT_RUN_LOG: log, AUDITKIT_RUN_SCAN_STATUS: '2' }));
    assert.equal(r.code, 2, name);
    assert.deepEqual(snapshot(out), before, `${name} bytes survive`);
    assert.ok(!existsSync(log) || readFileSync(log, 'utf8') === '', 'no stage ran');
  }
});

test('run-002: a marker file alone (wrong schema, other hash) does not prove ownership', { timeout: TIMEOUT }, async () => {
  const base = fresh('marker');
  const root = project(path.join(base, 'p'), CLEAN);
  const out = path.join(base, 'out');
  mkdirSync(out);
  writeFileSync(path.join(out, 'findings.json'), 'SENTINEL\n');
  for (const marker of ['not json', JSON.stringify({ schema: 'other', files: {} }),
    JSON.stringify({ schema: 'auditkit-run-output@1', files: { 'findings.json': ['00'] } })]) {
    writeFileSync(path.join(out, '.auditkit-run.json'), marker);
    const before = snapshot(out);
    const r = await runHarness({ dir: root, out }, childEnv());
    assert.equal(r.code, 2, marker);
    assert.deepEqual(snapshot(out), before);
  }
});

test('run-002: stage failure after inventory preserves the previous complete outputs', { timeout: TIMEOUT }, async () => {
  const base = fresh('failafter');
  const root = project(path.join(base, 'p'), CLEAN);
  const out = path.join(base, 'out');
  const ok = await runHarness({ dir: root, out }, childEnv());
  assert.equal(ok.code, 0, ok.stderr);
  const before = snapshot(out);
  for (const env of [{ AUDITKIT_RUN_SCAN_STATUS: '2' }, { AUDITKIT_RUN_REPORT_STATUS: '2' },
    { AUDITKIT_RUN_SCAN_NOWRITE: '1' }, { AUDITKIT_RUN_REPORT_STATUS: '5' }]) {
    const r = await runHarness({ dir: root, out }, childEnv(env));
    assert.equal(r.code, 2, JSON.stringify(env));
    assert.deepEqual(snapshot(out), before, `previous outputs intact after ${JSON.stringify(env)}`);
    assert.ok(noStaging(out), 'staging cleaned');
  }
  // Owned outputs can be replaced by a later good run (safe retry).
  const again = await runHarness({ dir: root, out }, childEnv());
  assert.equal(again.code, 0, again.stderr);
  // An owned file edited by hand is no longer owned.
  writeFileSync(path.join(out, 'AUDIT-REPORT.md'), 'my edits\n');
  const edited = snapshot(out);
  assert.equal((await runHarness({ dir: root, out }, childEnv())).code, 2);
  assert.deepEqual(snapshot(out), edited);
});

test('run-002: a marker listing old and new hashes (interrupted publication) still allows retry', { timeout: TIMEOUT }, async () => {
  const base = fresh('retry');
  const root = project(path.join(base, 'p'), CLEAN);
  const out = path.join(base, 'out');
  assert.equal((await runHarness({ dir: root, out }, childEnv())).code, 0);
  const m = JSON.parse(readFileSync(path.join(out, '.auditkit-run.json'), 'utf8'));
  assert.equal(m.schema, 'auditkit-run-output@1');
  for (const k of Object.keys(m.files)) m.files[k] = ['f'.repeat(64), ...m.files[k]];
  writeFileSync(path.join(out, '.auditkit-run.json'), JSON.stringify(m));
  assert.equal((await runHarness({ dir: root, out }, childEnv())).code, 0);
  const m2 = JSON.parse(readFileSync(path.join(out, '.auditkit-run.json'), 'utf8'));
  for (const k of Object.keys(m2.files)) assert.equal(m2.files[k].length, 1);
});

test('run-003: linked output folder, ancestor or destination file is refused; targets survive', { timeout: TIMEOUT }, async () => {
  const base = fresh('links');
  const root = project(path.join(base, 'p'), CLEAN);
  const victim = path.join(base, 'victim');
  mkdirSync(victim);
  writeFileSync(path.join(victim, 'inventory.json'), 'VICTIM\n');
  writeFileSync(path.join(victim, 'keep.txt'), 'VICTIM2\n');
  const before = snapshot(victim);
  symlinkSync(victim, path.join(base, 'linkdir'));
  const real = path.join(base, 'realout');
  mkdirSync(real);
  symlinkSync(path.join(victim, 'keep.txt'), path.join(real, 'findings.json'));
  symlinkSync(path.join(victim, 'gone.txt'), path.join(base, 'dangling'));
  for (const out of [path.join(base, 'linkdir'), path.join(base, 'linkdir', 'sub'), real, path.join(base, 'dangling')]) {
    const log = path.join(base, `calls-${path.basename(out)}.log`);
    const r = await runHarness({ dir: root, out }, childEnv({ AUDITKIT_RUN_LOG: log }));
    assert.equal(r.code, 2, out);
    assert.ok(!existsSync(log), `no stage ran for ${out}`);
    assert.deepEqual(snapshot(victim), before, `victim intact for ${out}`);
  }
  assert.ok(!existsSync(path.join(victim, 'gone.txt')));
  assert.ok(lstatSync(path.join(real, 'findings.json')).isSymbolicLink());
});

test('run-003: --out equal to the audited root is refused (direct and through a link)', { timeout: TIMEOUT }, async () => {
  const base = fresh('sameroot');
  const root = project(path.join(base, 'p'), CLEAN);
  symlinkSync(root, path.join(base, 'alias'));
  const before = snapshot(root);
  for (const [dir, out, cwd] of [[root, root, base], ['.', '.', root], [path.join(base, 'alias'), root, base]]) {
    const r = cli([dir, '--out', out], { cwd });
    assert.equal(r.status, 2, `${dir} -> ${out}`);
    assert.match(r.stderr, /audited folder/);
  }
  assert.deepEqual(snapshot(root), before);
});

test('run-009: diagnostics name the blocking output file or path', { timeout: TIMEOUT }, () => {
  const base = fresh('diag');
  const root = project(path.join(base, 'p'), CLEAN);
  const out = path.join(base, 'out');
  mkdirSync(path.join(out, 'findings.json'), { recursive: true });
  let r = cli([root, '--out', out]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /findings\.json/);
  assert.doesNotMatch(r.stderr, /cannot create output folder/);
  writeFileSync(path.join(base, 'afile'), 'x');
  r = cli([root, '--out', path.join(base, 'afile', 'sub')]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /afile exists and is not a folder/);
  r = cli([root, '--out', path.join(base, 'afile')]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /afile exists and is not a folder/);
});

// ------------------------------------------------------------------ signals

for (const sig of ['SIGTERM', 'SIGINT']) {
  test(`run-006: ${sig} is forwarded to the active stage, awaited, and nothing is published`, { timeout: TIMEOUT }, async () => {
    const base = fresh(`sig-${sig}`);
    const root = project(path.join(base, 'p'), CLEAN);
    const out = path.join(base, 'out');
    const ok = await runHarness({ dir: root, out }, childEnv());
    assert.equal(ok.code, 0, ok.stderr);
    const before = snapshot(out);
    const ready = path.join(base, 'ready');
    const got = path.join(base, 'got');
    const log = path.join(base, 'calls.log');
    const child = harness({ dir: root, out, scripts: { ...subs, scan: path.join(stagesDir, 'slow.mjs') } },
      childEnv({ AUDITKIT_RUN_READY: ready, AUDITKIT_RUN_GOT_SIGNAL: got, AUDITKIT_RUN_LOG: log }));
    const done = waitExit(child);
    const t0 = Date.now();
    while (!existsSync(ready)) {
      if (Date.now() - t0 > 15_000) { child.kill('SIGKILL'); assert.fail('stage never became ready'); }
      await new Promise((res) => setTimeout(res, 20));
    }
    const stagePid = Number(readFileSync(ready, 'utf8'));
    child.kill(sig);
    const r = await done;
    assert.equal(r.signal, null, 'runner handled the signal itself');
    assert.equal(r.code, 2);
    assert.equal(readFileSync(got, 'utf8').trim(), sig, 'stage received the forwarded signal');
    let alive = true;
    try { process.kill(stagePid, 0); } catch { alive = false; }
    assert.equal(alive, false, 'stage terminated before the runner exited');
    const names = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).name);
    assert.deepEqual(names, ['inventory'], 'no later stage ran');
    assert.deepEqual(snapshot(out), before, 'previous outputs and marker unchanged');
    assert.ok(noStaging(out));
  });
}
