import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { scan } from './scan.mjs';

const fixture = name => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const script = fileURLToPath(new URL('./scan.mjs', import.meta.url));
const project = fixture('project');
const rules = fixture('rules');

function cli(...args) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

async function temporaryDirectory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'auditkit-scan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('loads multiple packs and applies language and per-rule line ignores', async () => {
  const document = await scan(project, { rules });
  assert.equal(document.schema, 'auditkit-findings@1');
  assert.equal(document.root, project);
  assert.deepEqual(document.summary, { high: 0, medium: 3, low: 1, info: 3 });
  assert.deepEqual(document.findings.map(({ path, line, rule }) => [path, line, rule]), [
    ['notes.txt', 1, 'signals/note'],
    ['src/markers.sol', 1, 'signals/note'],
    ['src/markers.sol', 1, 'signals/review'],
    ['src/markers.sol', 3, 'signals/note'],
    ['src/markers.sol', 4, 'signals/review'],
    ['src/markers.sol', 6, 'signals/review'],
    ['vendor/markers.ts', 1, 'languages/script'],
  ]);
  assert.deepEqual(document.findings[2], {
    rule: 'signals/review', severity: 'medium', title: 'Review marker',
    path: 'src/markers.sol', line: 1, excerpt: 'REVIEW NOTE', advice: 'Review the marked line.',
  });
});

test('skips named directories at any depth but retains files with those names', async t => {
  const dir = await temporaryDirectory(t);
  for (const name of ['.git', 'node_modules', 'auditkit', 'vendor', 'generated']) {
    const folder = join(dir, 'nested', name);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'note.txt'), 'NOTE');
  }
  await writeFile(join(dir, 'vendor'), 'NOTE');
  const result = cli(dir, '--rules', rules, '--skip', 'vendor', '--skip', 'generated');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).findings.map(finding => finding.path), ['vendor']);
});

test('writes JSON to --out and uses an inclusive severity threshold', async t => {
  const out = join(await temporaryDirectory(t), 'findings.json');
  const args = [project, '--rules', rules, '--out', out, '--fail-on'];
  const high = cli(...args, 'high');
  assert.equal(high.status, 0, high.stderr);
  assert.equal(high.stdout, '');
  const output = await readFile(out, 'utf8');
  assert.equal(JSON.parse(output).summary.medium, 3);
  for (const threshold of ['medium', 'low', 'info']) {
    const result = cli(...args, threshold);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(await readFile(out, 'utf8'), output);
  }
});

test('returns zero findings for an empty rules directory', async t => {
  const empty = await temporaryDirectory(t);
  const result = cli(project, '--rules', empty, '--fail-on', 'info');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    schema: 'auditkit-findings@1', root: project, findings: [],
    summary: { high: 0, medium: 0, low: 0, info: 0 },
  });
});

test('caps excerpts, recognizes CRLF, and skips binary and invalid UTF-8', async t => {
  const dir = await temporaryDirectory(t);
  await writeFile(join(dir, 'script.JSX'), `blank\r\n  REVIEW${'x'.repeat(250)}  \r\n`);
  await writeFile(join(dir, 'binary'), Buffer.from('NOTE\0'));
  await writeFile(join(dir, 'invalid'), Buffer.concat([Buffer.from('NOTE'), Buffer.from([255])]));
  const { findings } = await scan(dir, { rules });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 2);
  assert.equal(findings[0].excerpt, 'REVIEW' + 'x'.repeat(194));
});

test('names packs that fail to load or contain malformed rules', () => {
  for (const [folder, diagnostic] of [
    ['broken', /unavailable\.mjs.*fixture load failure/u],
    ['malformed', /invalid\.mjs.*malformed rule/u],
  ]) {
    const result = cli(project, '--rules', fixture(folder));
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, diagnostic);
  }
});

test('returns status 2 for wrong usage and unavailable input', () => {
  for (const args of [
    [],
    [project, '--skip'],
    [project, '--fail-on', 'critical'],
    [project, '--unknown', 'value'],
    [fixture('missing'), '--rules', rules],
    [project, '--rules', fixture('missing')],
  ]) {
    const result = cli(...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^scan: /u);
  }
});
