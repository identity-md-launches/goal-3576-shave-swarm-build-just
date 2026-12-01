import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import defaultExport, {
  MAX_TEXT_BYTES,
  inventory,
  languageOf,
  main,
  parseArgs,
  roleOf,
  serialise,
} from './inventory.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, 'inventory.mjs');
const sample = path.join(here, 'fixtures', 'sample');

const scratch = mkdtempSync(path.join(os.tmpdir(), 'auditkit-inventory-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

let counter = 0;

/** Create a folder holding the given files: { 'a/b.sol': 'text' | Buffer }. */
function tree(files) {
  counter += 1;
  const dir = path.join(scratch, `case-${counter}`);
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, ...rel.split('/'));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
}

function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

function byPath(result) {
  return Object.fromEntries(result.files.map((file) => [file.path, file]));
}

function cli(args, options = {}) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', ...options });
}

function sink() {
  const chunks = [];
  return { write: (chunk) => chunks.push(String(chunk)), text: () => chunks.join('') };
}

const gitEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_AUTHOR_NAME: 'auditkit',
  GIT_AUTHOR_EMAIL: 'auditkit@example.invalid',
  GIT_COMMITTER_NAME: 'auditkit',
  GIT_COMMITTER_EMAIL: 'auditkit@example.invalid',
};

function git(cwd, ...args) {
  return spawnSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' });
}

const hasGit = (() => {
  const probe = spawnSync('git', ['--version'], { encoding: 'utf8' });
  return !probe.error && probe.status === 0;
})();

test('sample fixture: schema, order, language, role and line counts', () => {
  const result = inventory(sample);
  assert.equal(result.schema, 'auditkit-inventory@1');
  assert.deepEqual(Object.keys(result), ['schema', 'root', 'revision', 'provenance', 'files', 'totals']);
  assert.equal(result.root, path.resolve(sample).split(path.sep).join('/'));
  assert.ok(result.revision === null || /^[0-9a-f]{40,64}$/.test(result.revision));

  const expected = [
    ['LICENSE.txt', 'other', 'doc', 2],
    ['__tests__/index.spec.js', 'javascript', 'test', 2],
    ['contracts/Vault.sol', 'solidity', 'source', 11],
    ['contracts/Vault.t.sol', 'solidity', 'test', 11],
    ['data/blob.bin', 'other', 'other', 0],
    ['data/empty.dat', 'other', 'other', 0],
    ['data/table.csv', 'other', 'other', 3],
    ['docs/NOTES.md', 'other', 'doc', 3],
    ['src/index.js', 'javascript', 'source', 4],
    ['src/types.ts', 'typescript', 'source', 4],
    ['src/util.mjs', 'javascript', 'source', 1],
    ['tsconfig.json', 'other', 'config', 5],
    ['yarn.lock', 'other', 'config', 1],
  ];
  assert.deepEqual(
    result.files.map((file) => [file.path, file.language, file.role, file.lines]),
    expected,
  );
  for (const file of result.files) {
    assert.deepEqual(Object.keys(file), ['path', 'language', 'role', 'lines', 'bytes', 'sha256']);
    const content = readFileSync(path.join(sample, ...file.path.split('/')));
    assert.equal(file.bytes, content.length, file.path);
    assert.equal(file.sha256, sha256(content), file.path);
  }
  assert.deepEqual(result.totals, {
    files: 13,
    lines: 47,
    byLanguage: {
      solidity: { files: 2, lines: 22 },
      javascript: { files: 3, lines: 7 },
      typescript: { files: 1, lines: 4 },
      other: { files: 7, lines: 14 },
    },
  });
});

test('inventory is synchronous, repeatable and the default export', () => {
  assert.equal(defaultExport, inventory);
  const first = inventory(sample);
  assert.equal(typeof first.then, 'undefined');
  assert.deepEqual(inventory(sample), first);
  assert.deepEqual(inventory({ dir: sample }), first);
});

test('languages go by extension', () => {
  const cases = {
    'a.sol': 'solidity',
    'a.js': 'javascript',
    'a.mjs': 'javascript',
    'a.cjs': 'javascript',
    'a.jsx': 'javascript',
    'a.ts': 'typescript',
    'a.tsx': 'typescript',
    'a.d.ts': 'typescript',
    'A.SOL': 'solidity',
    'a.mts': 'typescript',
    'a.py': 'other',
    'a.json': 'other',
    'a.sol.bak': 'other',
    sol: 'other',
    '.js': 'other',
    'dir.sol/readme': 'other',
  };
  for (const [name, language] of Object.entries(cases)) {
    assert.equal(languageOf(name), language, name);
  }
});

test('roles: test, then config, then doc, then source, else other', () => {
  const cases = {
    // test: by folder
    'test/Vault.sol': 'test',
    'tests/helpers/setup.js': 'test',
    'src/__tests__/a.ts': 'test',
    'test/README.md': 'test',
    'test/package.json': 'test',
    'packages/core/test/data/blob.bin': 'test',
    // test: by name
    'src/Vault.t.sol': 'test',
    'src/a.test.js': 'test',
    'src/a.spec.ts': 'test',
    'src/a.test.d.ts': 'test',
    'notes.spec.md': 'test',
    // not test: the folder or the name only resembles one
    'testing/a.js': 'source',
    'src/tests.js': 'source',
    'src/test.js': 'source',
    'src/latest/a.js': 'source',
    'src/attest.sol': 'source',
    'Test/a.js': 'source',
    // config: manifests, lockfiles, settings
    'package.json': 'config',
    'foundry.toml': 'config',
    'remappings.txt': 'config',
    'requirements.txt': 'config',
    'hardhat.config.ts': 'config',
    'eslint.config.mjs': 'config',
    'tsconfig.build.json': 'config',
    'package-lock.json': 'config',
    'pnpm-lock.yaml': 'config',
    'Cargo.lock': 'config',
    'any.lock': 'config',
    '.github/workflows/ci.yml': 'config',
    '.gitignore': 'config',
    '.env.example': 'config',
    '.eslintrc.json': 'config',
    '.prettierrc': 'config',
    'settings.ini': 'config',
    // doc
    'README.md': 'doc',
    'docs/guide.rst': 'doc',
    'LICENSE.txt': 'doc',
    'NOTES.MD': 'doc',
    // source
    'src/Vault.sol': 'source',
    'scripts/deploy.cjs': 'source',
    'app/page.tsx': 'source',
    // other
    'abi/Vault.json': 'other',
    'LICENSE': 'other',
    'img/logo.png': 'other',
    'scripts/run.py': 'other',
  };
  for (const [name, role] of Object.entries(cases)) {
    assert.equal(roleOf(name), role, name);
  }
});

test('a walk classifies files under test folders and by test names', () => {
  const dir = tree({
    'test/Vault.sol': 'contract T {}\n',
    'tests/unit/a.js': 'export {};\n',
    'src/__tests__/b.ts': 'export {};\n',
    'src/Vault.t.sol': 'contract T {}\n',
    'src/a.test.js': 'export {};\n',
    'src/a.spec.ts': 'export {};\n',
    'src/a.js': 'export {};\n',
    'package.json': '{}\n',
    'README.md': '# x\n',
  });
  const files = byPath(inventory(dir));
  assert.deepEqual(
    Object.fromEntries(Object.entries(files).map(([name, file]) => [name, file.role])),
    {
      'README.md': 'doc',
      'package.json': 'config',
      'src/Vault.t.sol': 'test',
      'src/__tests__/b.ts': 'test',
      'src/a.js': 'source',
      'src/a.spec.ts': 'test',
      'src/a.test.js': 'test',
      'test/Vault.sol': 'test',
      'tests/unit/a.js': 'test',
    },
  );
});

test('paths are relative, forward-slashed and sorted by code unit', () => {
  const dir = tree({
    'b.sol': '',
    'B.sol': '',
    'a/z.sol': '',
    'a.sol': '',
    'a/b/c.sol': '',
    'a-b.sol': '',
    '_x.sol': '',
  });
  const paths = inventory(dir).files.map((file) => file.path);
  assert.deepEqual(paths, ['B.sol', '_x.sol', 'a-b.sol', 'a.sol', 'a/b/c.sol', 'a/z.sol', 'b.sol']);
  for (const p of paths) assert.ok(!p.includes('\\') && !p.startsWith('/') && !p.startsWith('.'));
});

test('a walk skips .git, node_modules, auditkit and each skip name, at any depth', () => {
  const dir = tree({
    'src/a.sol': 'a\n',
    '.git/config': 'x\n',
    'node_modules/dep/index.js': 'x\n',
    'auditkit/inventory/inventory.mjs': 'x\n',
    'packages/p/node_modules/dep/index.js': 'x\n',
    'packages/p/src/b.sol': 'b\n',
    'lib/forge-std/Test.sol': 'x\n',
    'out/Vault.json': '{}\n',
    'packages/p/out/b.json': '{}\n',
    'docs/out/keep.md': 'x\n',
    'src/auditkit': 'a file, not a folder\n',
  });
  const paths = (result) => result.files.map((file) => file.path);
  assert.deepEqual(paths(inventory(dir)), [
    'docs/out/keep.md',
    'lib/forge-std/Test.sol',
    'out/Vault.json',
    'packages/p/out/b.json',
    'packages/p/src/b.sol',
    'src/a.sol',
    'src/auditkit',
  ]);
  assert.deepEqual(paths(inventory(dir, { skip: ['lib', 'out'] })), [
    'packages/p/src/b.sol',
    'src/a.sol',
    'src/auditkit',
  ]);
  assert.deepEqual(paths(inventory(dir, { skip: 'lib' })), paths(inventory(dir, { skip: ['lib'] })));
  // A name with a slash is a folder path relative to the audited folder.
  assert.deepEqual(paths(inventory(dir, { skip: ['lib', 'packages/p/out/', './out'] })), [
    'docs/out/keep.md',
    'packages/p/src/b.sol',
    'src/a.sol',
    'src/auditkit',
  ]);
  // A skip name is a folder name: a file of that name stays.
  assert.ok(paths(inventory(dir, { skip: ['a.sol'] })).includes('src/a.sol'));
});

test('the audited folder itself is walked whatever its name', () => {
  const dir = tree({ 'auditkit/x/a.js': 'x\n', 'auditkit/node_modules/b.js': 'x\n' });
  const result = inventory(path.join(dir, 'auditkit'));
  assert.deepEqual(result.files.map((file) => file.path), ['x/a.js']);
});

test('line counts: newlines plus an unterminated last line', () => {
  const dir = tree({
    'empty.js': '',
    'one.js': 'a',
    'one-nl.js': 'a\n',
    'two.js': 'a\nb',
    'crlf.js': 'a\r\nb\r\n',
    'blank.js': '\n\n\n',
    'utf8.js': '// héllo ☃\n',
  });
  const files = byPath(inventory(dir));
  assert.equal(files['empty.js'].lines, 0);
  assert.equal(files['one.js'].lines, 1);
  assert.equal(files['one-nl.js'].lines, 1);
  assert.equal(files['two.js'].lines, 2);
  assert.equal(files['crlf.js'].lines, 2);
  assert.equal(files['blank.js'].lines, 3);
  assert.equal(files['utf8.js'].lines, 1);
  assert.equal(files['utf8.js'].bytes, Buffer.byteLength('// héllo ☃\n'));
  assert.equal(files['empty.js'].role, 'source');
});

test('sha256 and bytes are those of the file content', () => {
  const dir = tree({ 'abc.txt': 'abc' });
  const [file] = inventory(dir).files;
  assert.equal(file.bytes, 3);
  assert.equal(file.sha256, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('a file over 2 MB or holding a NUL byte is other with lines 0', () => {
  assert.equal(MAX_TEXT_BYTES, 2097152);
  const line = Buffer.from('// filler line of a generated bundle\n');
  const atLimit = Buffer.alloc(MAX_TEXT_BYTES, 0x0a);
  const overLimit = Buffer.concat([Buffer.alloc(MAX_TEXT_BYTES - line.length + 1, 0x20), line]);
  assert.equal(overLimit.length, MAX_TEXT_BYTES + 1);
  const nul = Buffer.from('contract A {}\n\0\n');
  const dir = tree({
    'src/at-limit.js': atLimit,
    'src/bundle.js': overLimit,
    'test/big.t.sol': overLimit,
    'src/Nul.sol': nul,
    'docs/nul.md': nul,
    'package.json': nul,
  });
  const result = inventory(dir);
  const files = byPath(result);
  assert.deepEqual(
    { ...files['src/at-limit.js'], sha256: '' },
    { path: 'src/at-limit.js', language: 'javascript', role: 'source', lines: MAX_TEXT_BYTES, bytes: MAX_TEXT_BYTES, sha256: '' },
  );
  for (const name of ['src/bundle.js', 'test/big.t.sol']) {
    assert.equal(files[name].role, 'other', name);
    assert.equal(files[name].lines, 0, name);
    assert.equal(files[name].bytes, MAX_TEXT_BYTES + 1, name);
    assert.equal(files[name].sha256, sha256(overLimit), name);
  }
  for (const name of ['src/Nul.sol', 'docs/nul.md', 'package.json']) {
    assert.equal(files[name].role, 'other', name);
    assert.equal(files[name].lines, 0, name);
    assert.equal(files[name].bytes, nul.length, name);
    assert.equal(files[name].sha256, sha256(nul), name);
  }
  // Language still goes by extension.
  assert.equal(files['src/bundle.js'].language, 'javascript');
  assert.equal(files['src/Nul.sol'].language, 'solidity');
  assert.equal(result.totals.files, 6);
  assert.equal(result.totals.lines, MAX_TEXT_BYTES);
  assert.deepEqual(result.totals.byLanguage.solidity, { files: 2, lines: 0 });
});

test('totals list every language, zero when absent', () => {
  const dir = tree({ 'a.sol': 'a\nb\n' });
  assert.deepEqual(inventory(dir).totals, {
    files: 1,
    lines: 2,
    byLanguage: {
      solidity: { files: 1, lines: 2 },
      javascript: { files: 0, lines: 0 },
      typescript: { files: 0, lines: 0 },
      other: { files: 0, lines: 0 },
    },
  });
  const empty = tree({});
  const result = inventory(empty);
  assert.deepEqual(result.files, []);
  assert.equal(result.totals.files, 0);
  assert.equal(result.totals.lines, 0);
});

test('symbolic links are not followed or listed', (t) => {
  const dir = tree({ 'src/a.sol': 'a\n' });
  const outside = tree({ 'secret.sol': 's\n' });
  try {
    symlinkSync(outside, path.join(dir, 'linked'), 'dir');
    symlinkSync(path.join(outside, 'secret.sol'), path.join(dir, 'src', 'link.sol'), 'file');
    symlinkSync(dir, path.join(dir, 'src', 'loop'), 'dir');
  } catch {
    t.skip('symbolic links cannot be created here');
    return;
  }
  assert.deepEqual(inventory(dir).files.map((file) => file.path), ['src/a.sol']);
});

test('revision is null where the folder is no Git checkout', () => {
  const dir = tree({ 'a.sol': 'a\n' });
  const before = process.env.GIT_CEILING_DIRECTORIES;
  process.env.GIT_CEILING_DIRECTORIES = scratch;
  try {
    assert.equal(inventory(dir).revision, null);
  } finally {
    if (before === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
    else process.env.GIT_CEILING_DIRECTORIES = before;
  }
});

test('revision is null where Git is absent', () => {
  const dir = tree({ 'a.sol': 'a\n' });
  const emptyBin = tree({});
  const run = cli([dir], { env: { ...process.env, PATH: emptyBin, Path: emptyBin } });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).revision, null);
});

test('revision is the commit of a Git checkout', { skip: !hasGit && 'git is not installed' }, (t) => {
  const dir = tree({ 'src/a.sol': 'a\n', 'README.md': '# x\n' });
  const steps = [
    ['init', '-q'],
    ['add', '-A'],
    ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'first'],
  ];
  for (const step of steps) {
    const run = git(dir, ...step);
    if (run.status !== 0) {
      t.skip(`git ${step.join(' ')} failed here: ${run.stderr}`);
      return;
    }
  }
  const head = git(dir, 'rev-parse', 'HEAD').stdout.trim();
  assert.match(head, /^[0-9a-f]{40,64}$/);

  const result = inventory(dir);
  assert.equal(result.revision, head);
  assert.deepEqual(result.files.map((file) => file.path), ['README.md', 'src/a.sol']);
  // A tracked subfolder is part of the same checkout.
  assert.equal(inventory(path.join(dir, 'src')).revision, head);
  // An untracked folder inside it is not at that commit.
  mkdirSync(path.join(dir, 'untracked'));
  writeFileSync(path.join(dir, 'untracked', 'b.sol'), 'b\n');
  assert.equal(inventory(path.join(dir, 'untracked')).revision, null);
  // Git variables left by a hook do not redirect the lookup.
  const hooked = cli([dir], { env: { ...process.env, GIT_DIR: path.join(scratch, 'nowhere') } });
  assert.equal(JSON.parse(hooked.stdout).revision, head);
});

test('a checkout without a commit has revision null', { skip: !hasGit && 'git is not installed' }, (t) => {
  const dir = tree({ 'a.sol': 'a\n' });
  if (git(dir, 'init', '-q').status !== 0) {
    t.skip('git init failed here');
    return;
  }
  assert.equal(inventory(dir).revision, null);
});

test('the function throws exitCode 2 for a missing folder, a file, or no folder', () => {
  const dir = tree({ 'a.sol': 'a\n' });
  for (const bad of [path.join(dir, 'missing'), path.join(dir, 'a.sol'), '', undefined, 7]) {
    assert.throws(() => inventory(bad), (error) => error.exitCode === 2 && error instanceof Error);
  }
  assert.throws(() => inventory(dir, { skip: [''] }), (error) => error.exitCode === 2);
});

test('command: writes the inventory JSON to standard output, exit 0', () => {
  const run = cli([sample]);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  assert.ok(run.stdout.endsWith('}\n'));
  assert.deepEqual(JSON.parse(run.stdout), inventory(sample));
  assert.equal(run.stdout, serialise(inventory(sample)));
});

test('command: a relative folder gives the same paths', () => {
  const run = cli(['sample'], { cwd: path.join(here, 'fixtures') });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout).files, inventory(sample).files);
});

test('command: --out writes the file, creates its folder and prints nothing', () => {
  const dir = tree({ 'a.sol': 'a\n' });
  const out = path.join(tree({}), 'deep', 'inventory.json');
  const run = cli([dir, '--out', out]);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, '');
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), inventory(dir));
});

test('command: an --out file inside the audited folder is not listed', () => {
  const dir = tree({ 'a.sol': 'a\n' });
  const out = path.join(dir, 'inventory.json');
  for (let i = 0; i < 2; i += 1) {
    const run = cli([`--out=${out}`, dir]);
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).files.map((file) => file.path), ['a.sol']);
  }
  assert.deepEqual(inventory(dir).files.map((file) => file.path), ['a.sol', 'inventory.json']);
});

test('command: --skip repeats and takes either form', () => {
  const dir = tree({ 'src/a.sol': 'a\n', 'lib/b.sol': 'b\n', 'out/c.json': '{}\n' });
  const run = cli([dir, '--skip', 'lib', '--skip=out']);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout).files.map((file) => file.path), ['src/a.sol']);
});

test('command: wrong usage exits 2 with the usage on standard error', () => {
  const dir = tree({ 'a.sol': 'a\n' });
  const wrong = [
    [],
    [dir, 'extra'],
    [dir, '--out'],
    [dir, '--skip'],
    [dir, '--skip='],
    [dir, '--bogus'],
    [dir, '--out', 'a.json', '--out', 'b.json'],
    ['--skip', 'lib'],
  ];
  for (const args of wrong) {
    const run = cli(args, { cwd: scratch });
    assert.equal(run.status, 2, JSON.stringify(args));
    assert.equal(run.stdout, '', JSON.stringify(args));
    assert.match(run.stderr, /usage: node auditkit\/inventory\/inventory\.mjs <dir>/);
  }
  assert.ok(!existsSync(path.join(scratch, 'a.json')));
});

test('command: unreadable input exits 2', () => {
  const dir = tree({ 'a.sol': 'a\n' });
  for (const bad of [path.join(dir, 'missing'), path.join(dir, 'a.sol')]) {
    const run = cli([bad]);
    assert.equal(run.status, 2);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /^inventory: cannot read folder /);
  }
  // --out under a path that is a file cannot be written.
  const run = cli([dir, '--out', path.join(dir, 'a.sol', 'inventory.json')]);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /^inventory: cannot write /);
});

test('command: a file that cannot be read exits 2 and names it', (t) => {
  const dir = tree({ 'a.sol': 'a\n', 'locked.sol': 'b\n' });
  const locked = path.join(dir, 'locked.sol');
  chmodSync(locked, 0o000);
  t.after(() => chmodSync(locked, 0o644));
  try {
    readFileSync(locked);
    t.skip('file modes do not stop reads here');
    return;
  } catch {
    // unreadable, as the case needs
  }
  const run = cli([dir]);
  assert.equal(run.status, 2);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /^inventory: cannot read file .*locked\.sol: EACCES\n$/);
});

test('command: --help prints the usage, exit 0', () => {
  const run = cli(['--help']);
  assert.equal(run.status, 0);
  assert.match(run.stdout, /^usage: node auditkit\/inventory\/inventory\.mjs <dir> \[--out file\] \[--skip name\]\n$/);
});

test('main returns the exit status and writes to the streams it is given', () => {
  const stdout = sink();
  const stderr = sink();
  assert.equal(main([sample], { stdout, stderr }), 0);
  assert.equal(stdout.text(), serialise(inventory(sample)));
  assert.equal(stderr.text(), '');

  const out2 = sink();
  const err2 = sink();
  assert.equal(main([], { stdout: out2, stderr: err2 }), 2);
  assert.equal(out2.text(), '');
  assert.match(err2.text(), /missing <dir>/);
});

test('parseArgs reads the folder, --out and each --skip', () => {
  assert.deepEqual(parseArgs(['d', '--skip', 'a', '--out', 'o.json', '--skip=b']), {
    dir: 'd',
    out: 'o.json',
    skip: ['a', 'b'],
    help: false,
  });
  assert.deepEqual(parseArgs(['--', '-odd-name']).dir, '-odd-name');
  assert.throws(() => parseArgs(['d', '-x']), /unknown option -x/);
});
