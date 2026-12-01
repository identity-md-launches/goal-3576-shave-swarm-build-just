import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { inventory } from './inventory.mjs';

const script = fileURLToPath(new URL('./inventory.mjs', import.meta.url));
const posixOnly = { skip: process.platform === 'win32' && 'requires POSIX filenames or symlinks' };

function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'inventory-regression-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function cli(cwd, args, env) {
  const run = spawnSync(process.execPath, [script, ...args], {
    cwd, env, encoding: 'utf8', timeout: 20000,
  });
  assert.ifError(run.error);
  return run;
}

function assertBytes(file, content) {
  const bytes = Buffer.from(content);
  assert.equal(file.bytes, bytes.length, file.path);
  assert.equal(file.sha256, createHash('sha256').update(bytes).digest('hex'), file.path);
}

test('inventory-output-final-symlink preserves the source', posixOnly, (t) => {
  const dir = fixture(t);
  const source = path.join(dir, 'a.js');
  const out = path.join(dir, 'out.json');
  writeFileSync(source, 'source\n');
  symlinkSync('a.js', out);
  const run = cli(dir, ['.', '--out', 'out.json']);
  assert.equal(readFileSync(source, 'utf8'), 'source\n');
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /cannot write .*symbolic link/);
  assert.ok(lstatSync(out).isSymbolicLink());
});

test('inventory-output-path-alias excludes output on both runs', posixOnly, (t) => {
  const dir = fixture(t);
  mkdirSync(path.join(dir, 'real'));
  symlinkSync('real', path.join(dir, 'alias'), 'dir');
  symlinkSync('real', path.join(dir, 'root-alias'), 'dir');
  writeFileSync(path.join(dir, 'real', 'a.js'), 'source\n');
  const out = path.join(dir, 'alias', 'new', 'out.json');
  for (const root of ['real', 'root-alias']) {
    const run = cli(dir, [root, '--out', out]);
    assert.equal(run.status, 0, run.stderr);
    const result = JSON.parse(readFileSync(out, 'utf8'));
    assert.deepEqual(result.files.map((file) => file.path), ['a.js']);
    assert.equal(result.root, path.join(dir, root));
  }
});

test('inventory-bare-cr-line-count preserves raw bytes across newline styles', (t) => {
  const dir = fixture(t);
  const cases = {
    bare: ['first\rMARK\r', 2],
    lf: ['a\nb\n', 2],
    crlf: ['a\r\nb\r\n', 2],
    mixed: ['a\r\nb\rc\n\r', 4],
    empty: ['', 0],
    tail: ['a\r\nb\rc', 3],
  };
  for (const [name, [content]] of Object.entries(cases)) writeFileSync(path.join(dir, name), content);
  for (const file of inventory(dir).files) {
    const [content, lines] = cases[file.path];
    assert.equal(file.lines, lines, file.path);
    assertBytes(file, content);
  }
});

test('inventory-option-as-value requires equals for flag-like values', (t) => {
  const dir = fixture(t);
  writeFileSync(path.join(dir, 'a.js'), 'source\n');
  for (const args of [['--out', '--skip'], ['--out', '--'], ['--skip', '--help']]) {
    const run = cli(dir, ['.', ...args]);
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, /needs a value/);
    assert.equal(run.stdout, '');
  }
  assert.equal(existsSync(path.join(dir, '--skip')), false);
  assert.equal(existsSync(path.join(dir, '--')), false);
  const run = cli(dir, ['.', '--out=--skip']);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, '--skip'), 'utf8')).files.map((file) => file.path), ['a.js']);
});

test('inventory-posix-backslash-role keeps a literal backslash in the basename', posixOnly, (t) => {
  const dir = fixture(t);
  mkdirSync(path.join(dir, 'test'));
  writeFileSync(path.join(dir, 'test', 'a.js'), 'test\n');
  writeFileSync(path.join(dir, 'test\\a.js'), 'source\n');
  assert.deepEqual(inventory(dir).files.map(({ path, role }) => [path, role]), [
    ['test/a.js', 'test'],
    ['test\\a.js', 'source'],
  ]);
});

test('inventory-non-utf8-path diagnoses raw ff before using its decoded alias', posixOnly, (t) => {
  const dir = fixture(t);
  const invalid = Buffer.concat([Buffer.from(`${dir}/bad-`), Buffer.of(0xff), Buffer.from('.js')]);
  writeFileSync(invalid, 'raw\n');
  for (const withAlias of [false, true]) {
    if (withAlias) writeFileSync(path.join(dir, 'bad-\uFFFD.js'), 'valid\n');
    const run = cli(dir, ['.', '--out', 'out.json']);
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, /unsupported filename encoding.*ff/i);
    assert.equal(existsSync(path.join(dir, 'out.json')), false);
  }
});

test('inventory accepts a valid UTF-8 replacement-character basename', (t) => {
  const dir = fixture(t);
  const name = 'valid-\uFFFD.js';
  writeFileSync(path.join(dir, name), 'valid\n');
  const [file] = inventory(dir).files;
  assert.equal(file.path, name);
  assertBytes(file, 'valid\n');
});

test('inventory-solidity-test-suffix-case classifies uppercase Solidity suffixes', (t) => {
  const dir = fixture(t);
  writeFileSync(path.join(dir, 'Vault.t.SOL'), 'contract Vault {}\n');
  const [file] = inventory(dir).files;
  assert.equal(file.language, 'solidity');
  assert.equal(file.role, 'test');
});

test('inventory TypeScript includes mts and cts', (t) => {
  const dir = fixture(t);
  for (const name of ['a.cts', 'b.mts']) writeFileSync(path.join(dir, name), 'export {};\n');
  const result = inventory(dir);
  assert.deepEqual(result.files.map(({ language, role }) => [language, role]), [
    ['typescript', 'source'],
    ['typescript', 'source'],
  ]);
  assert.deepEqual(result.totals.byLanguage.typescript, { files: 2, lines: 2 });
});

test('inventory-head-provenance describes clean, dirty, untracked and missing-Git bytes', (t) => {
  const dir = fixture(t);
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: os.devNull,
  };
  const git = (...args) => {
    const run = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8', timeout: 10000 });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  git('init', '-q');
  writeFileSync(path.join(dir, 'tracked.js'), 'clean\n');
  git('add', 'tracked.js');
  git('-c', 'user.name=Inventory Test', '-c', 'user.email=inventory@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=./no-hooks', 'commit', '-qm', 'fixture');
  const head = git('rev-parse', 'HEAD');

  function verify(result, revision, expected) {
    assert.deepEqual(result.files.map((file) => file.path), Object.keys(expected));
    for (const file of result.files) assertBytes(file, expected[file.path]);
    assert.equal(result.revision, revision);
    assert.deepEqual(result.provenance, { kind: 'working-tree', verified: false });
  }

  verify(inventory(dir), head, { 'tracked.js': 'clean\n' });
  writeFileSync(path.join(dir, 'tracked.js'), 'dirty\n');
  verify(inventory(dir), head, { 'tracked.js': 'dirty\n' });
  writeFileSync(path.join(dir, 'untracked.js'), 'untracked\n');
  const expected = { 'tracked.js': 'dirty\n', 'untracked.js': 'untracked\n' };
  verify(inventory(dir), head, expected);

  const emptyBin = fixture(t);
  const run = cli(dir, ['.'], { ...env, PATH: emptyBin, Path: emptyBin });
  assert.equal(run.status, 0, run.stderr);
  verify(JSON.parse(run.stdout), null, expected);
});
