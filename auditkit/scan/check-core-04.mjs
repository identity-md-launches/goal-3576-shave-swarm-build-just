import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const scanner = join(repo, 'auditkit/scan/scan.mjs');
const scratch = join(repo, 'test/scratch/scan-core-04');
await mkdir(scratch, { recursive: true });
const temp = await mkdtemp(join(scratch, 'case-'));
const env = { ...process.env, TMPDIR: temp };
const cli = (...args) => spawnSync(process.execPath, [scanner, ...args], {
  cwd: repo, env, encoding: 'utf8',
});
const makePack = async (folder, text) => {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'signals.mjs'), `export default [{
    id: 'signals/hit', title: 'Hit', severity: 'low', languages: ['*'],
    pattern: /MARK/u, advice: 'Review it.',
  }];\n`);
  await writeFile(join(folder, 'signals.test.mjs'), text);
};
const project = join(temp, 'project');
const packs = join(temp, 'packs');
await mkdir(project, { recursive: true });
try {
  // Production default discovery must not import test modules from any shipped pack.
  const defaultsDir = join(temp, 'defaults');
  await mkdir(defaultsDir);
  await writeFile(join(defaultsDir, 'a.sol'), 'contract A { function f() public { tx.origin; } }\n');
  await writeFile(join(defaultsDir, 'a.js'), 'eval(x);\n');
  const defaults = cli(defaultsDir);
  assert.equal(defaults.status, 0, defaults.stderr);
  // Runtime warnings from the host (e.g. proxy agent notices) are not scanner chatter.
  const chatter = defaults.stderr.split('\n')
    .filter(line => line.trim() && !/^\(node:\d+\) \[?\w*/u.test(line) && !/^\(Use `node/u.test(line));
  assert.deepEqual(chatter, []);
  assert.equal(JSON.parse(defaults.stdout).schema, 'auditkit-findings@1');

  await makePack(packs, "throw new Error('test module must be excluded');\n");
  await writeFile(join(project, 'input.txt'), [
    'MARK // auditkit-ignore signals/hit reason',
    '// auditkit-ignore signals/hit reason',
    'MARK',
    'MARK // auditkit-ignored signals/hit',
    'MARK // auditkit-ignore signals/hit-extra',
    'const text = \"auditkit-ignore signals/hit\"; MARK',
    'MARK // auditkit-ignore signals/hit-extra reason',
  ].join('\n'));
  let output = cli(project, '--rules', packs);
  assert.equal(output.status, 0, output.stderr);
  assert.deepEqual(JSON.parse(output.stdout).findings.map(({ line }) => line), [4, 5, 6, 7]);

  await mkdir(join(project, 'parent', 'skip', 'deep'), { recursive: true });
  await mkdir(join(project, 'parent', 'keep', 'skip'), { recursive: true });
  await writeFile(join(project, 'parent', 'skip', 'deep', 'a.txt'), 'MARK');
  await writeFile(join(project, 'parent', 'keep', 'skip', 'a.txt'), 'MARK');
  await writeFile(join(project, 'skip'), 'MARK');
  output = cli(project, '--rules', packs, '--skip', 'parent/./skip///', '--skip', 'parent/skip');
  assert.equal(output.status, 0, output.stderr);
  const kept = JSON.parse(output.stdout).findings.map(({ path }) => path);
  assert(kept.includes('parent/keep/skip/a.txt'));
  assert(kept.includes('skip'));
  assert(!kept.includes('parent/skip/deep/a.txt'));
  output = cli(project, '--rules', packs, '--skip', 'skip');
  assert.equal(output.status, 0, output.stderr);
  const bareSkipped = JSON.parse(output.stdout).findings.map(({ path }) => path);
  assert(bareSkipped.includes('skip'));
  assert(!bareSkipped.some(path => path.endsWith('/skip/a.txt')));

  await writeFile(join(project, 'types.mts'), 'MARK');
  await writeFile(join(project, 'types.cts'), 'MARK');
  const extensions = JSON.parse(cli(project, '--rules', packs).stdout).findings.map(({ path }) => path);
  assert(extensions.includes('types.mts') && extensions.includes('types.cts'));

  const alias = join(temp, 'project-alias');
  await symlink(project, alias, 'dir');
  const out = join(alias, 'out.json');
  await writeFile(join(project, 'out.json'), 'MARK');
  for (let i = 0; i < 2; i++) {
    const result = cli(project, '--rules', packs, '--out', out);
    assert.equal(result.status, 0, result.stderr);
    const document = JSON.parse(await readFile(out, 'utf8'));
    assert(!document.findings.some(({ path }) => path === 'out.json'));
    const paths = document.findings.map(({ path }) => path).join('\n');
    if (i === 0) await writeFile(join(temp, 'paths.txt'), paths);
    else assert.equal(paths, await readFile(join(temp, 'paths.txt'), 'utf8'));
  }

  const malformed = join(temp, 'malformed');
  await mkdir(malformed);
  await writeFile(join(malformed, 'bad.MJS'), 'export default [];');
  output = cli(project, '--rules', malformed);
  assert.equal(output.status, 2);
  assert.match(output.stderr, /uppercase \.MJS/u);

  const empty = join(temp, 'empty');
  await mkdir(empty);
  output = cli(project, '--rules', empty);
  assert.equal(output.status, 2);
  assert.match(output.stderr, /no production rules/u);

  const linked = join(temp, 'linked');
  await mkdir(linked);
  await symlink(join(packs, 'signals.mjs'), join(linked, 'signals.mjs'));
  output = cli(project, '--rules', linked);
  assert.equal(output.status, 2);
  assert.match(output.stderr, /symbolic links are not supported/u);

  console.log('scan-core-04: all regression checks passed');
} finally {
  await rm(temp, { recursive: true, force: true });
}
