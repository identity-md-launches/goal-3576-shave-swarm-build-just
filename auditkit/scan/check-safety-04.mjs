// scan-safety-04 regression check: excerpt masking, read/line caps, coverage reporting,
// --out symlink refusal, then both existing scanner checks. Bounded; failures propagate.
// Passing this check does not certify security (see REVIEW-SAFETY-04.md).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const scanner = join(repo, 'auditkit/scan/scan.mjs');
const scratch = join(repo, 'test/scratch/scan-safety-04');
await mkdir(scratch, { recursive: true });
const temp = await mkdtemp(join(scratch, 'case-'));
const tmpdir = join(temp, 'tmp');
await mkdir(tmpdir);
// Minimal child environment: absolute writable TMPDIR, nothing inherited that alters Node.
const env = { TMPDIR: tmpdir, TMP: tmpdir, TEMP: tmpdir, PATH: process.env.PATH ?? '' };
const MiB2 = 2097152;
const run = (args, timeout = 60000) => {
  const result = spawnSync(process.execPath, args, {
    cwd: repo, env, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return result;
};
const cli = (...args) => run([scanner, ...args]);
const scannerStderr = text => text.split('\n')
  .filter(line => line.trim() && !/^\(node:\d+\) /u.test(line) && !/^\(Use `node/u.test(line));
const marker = () => 'nonfunctional' + randomBytes(12).toString('hex');
const ruleSeverity = new Map();
for (const pack of ['secrets', 'web']) {
  const { default: rules } = await import(new URL(`../rules/${pack}.mjs`, import.meta.url).href);
  for (const rule of rules) ruleSeverity.set(rule.id, rule.severity);
}
let passed = 0;
const step = async (name, body) => {
  await body();
  passed++;
  console.log(`ok - ${name}`);
};

try {
  await step('secrets on a line redact every excerpt on that line (JSON stdout and --out)', async () => {
    const dir = join(temp, 'secrets');
    await mkdir(dir);
    const hex = randomBytes(32).toString('hex');
    const m = Array.from({ length: 8 }, marker);
    const lines = [
      `const privateKey = "${hex}";`,
      `-----BEGIN RSA PRIVATE KEY----- ${m[0]}`,
      `const db_password = "${m[1]}";`,
      `const settings = { apiKey: "${m[2]}" };`,
      `const url = "https://user:${m[3]}@example.invalid/path";`,
      `const access_token = '${m[4]}';`,
      `eval(input); const api_key = "${m[5]}";`,
      `eval(other); const password = "${m[6]}"; // auditkit-ignore secrets/hardcoded-password`,
      `eval(plain); // ${m[7]}`,
    ];
    await writeFile(join(dir, 'config.js'), lines.join('\n') + '\n');
    const markers = [hex, ...m.slice(0, 7)];
    const out = join(temp, 'secrets-out.json');
    const result = cli(dir, '--out', out);
    assert.equal(result.status, 0, result.stderr);
    const stdout = cli(dir);
    assert.equal(stdout.status, 0, stdout.stderr);
    for (const text of [stdout.stdout, await readFile(out, 'utf8')]) {
      for (const value of markers) assert(!text.includes(value), `marker leaked: ${value.slice(0, 12)}…`);
      const document = JSON.parse(text);
      assert.equal(document.schema, 'auditkit-findings@1');
      const got = document.findings.map(({ rule, path, line, severity, excerpt }) =>
        [rule, path, line, severity, excerpt]);
      const R = '[REDACTED]';
      const expected = [
        ['secrets/hex-private-key', 'config.js', 1, 'high', R],
        ['secrets/pem-private-key', 'config.js', 2, 'high', R],
        ['secrets/hardcoded-password', 'config.js', 3, 'high', R],
        ['secrets/hardcoded-api-key', 'config.js', 4, 'high', R],
        ['secrets/url-credentials', 'config.js', 5, 'high', R],
        ['secrets/hardcoded-access-token', 'config.js', 6, 'high', R],
        ['secrets/hardcoded-api-key', 'config.js', 7, 'high', R],
        ['web/eval', 'config.js', 7, 'high', R],
        ['web/eval', 'config.js', 8, 'high', R],
        ['web/eval', 'config.js', 9, 'high', `eval(plain); // ${m[7]}`],
      ];
      assert.deepEqual(got, expected.map(([rule, path, line, , excerpt]) =>
        [rule, path, line, ruleSeverity.get(rule), excerpt]));
      assert.equal(document.coverage.complete, true);
      assert.equal(document.coverage.filesScanned, 1);
      for (const finding of document.findings) {
        for (const key of ['rule', 'severity', 'title', 'path', 'line', 'excerpt', 'advice']) {
          assert.ok(key in finding, key);
        }
      }
    }
  });

  await step('2 MiB boundary, NUL, invalid UTF-8 and threshold semantics', async () => {
    const dir = join(temp, 'bounds');
    await mkdir(dir);
    const tail = 'eval(x);\n';
    const body = size => ('/' .repeat(99) + '\n').repeat(Math.floor((size - tail.length) / 100))
      .padEnd(size - tail.length, '/') + tail;
    const atCap = body(MiB2);
    assert.equal(Buffer.byteLength(atCap), MiB2);
    await writeFile(join(dir, 'at-cap.js'), atCap);
    await writeFile(join(dir, 'over-cap.js'), body(MiB2 + 1));
    await writeFile(join(dir, 'nul.js'), Buffer.from('eval(x);\0\n'));
    await writeFile(join(dir, 'bad.js'), Buffer.concat([Buffer.from('eval(x);'), Buffer.from([0xc3, 0x28, 0x0a])]));
    const result = cli(dir, '--fail-on', 'info');
    assert.equal(result.status, 1, result.stderr);
    const document = JSON.parse(result.stdout);
    assert.deepEqual(document.findings.map(f => [f.path, f.rule]), [['at-cap.js', 'web/eval']]);
    assert.equal(document.coverage.complete, false);
    assert.equal(document.coverage.filesScanned, 1);
    assert.ok(document.coverage.rulesLoaded > 0);
    assert.deepEqual(document.coverage.skipped, [
      { path: 'bad.js', reason: 'invalid-utf8' },
      { path: 'nul.js', reason: 'binary' },
      { path: 'over-cap.js', reason: 'oversized' },
    ]);
    assert.match(scannerStderr(result.stderr).join('\n'), /warning: incomplete coverage, 3 omission/u);

    // Omissions alone do not change the 0/1 threshold result.
    const only = join(temp, 'only-omitted');
    await mkdir(only);
    await writeFile(join(only, 'over-cap.js'), body(MiB2 + 1));
    const omitted = cli(only, '--fail-on', 'info');
    assert.equal(omitted.status, 0, omitted.stderr);
    const doc = JSON.parse(omitted.stdout);
    assert.deepEqual(doc.findings, []);
    assert.equal(doc.coverage.complete, false);
    assert.equal(doc.coverage.filesScanned, 0);
    assert.match(omitted.stderr, /warning: incomplete coverage/u);
  });

  await step('4096/4097 line caps and small matches after a skipped long line', async () => {
    const dir = join(temp, 'lines');
    await mkdir(dir);
    const pad = n => 'eval(x);' + ' '.repeat(n - 'eval(x);'.length);
    await writeFile(join(dir, 'a.js'), [pad(4096), pad(4097), 'eval(after);'].join('\n'));
    const result = cli(dir);
    assert.equal(result.status, 0, result.stderr);
    const document = JSON.parse(result.stdout);
    assert.deepEqual(document.findings.map(f => f.line), [1, 3]);
    assert.deepEqual(document.coverage.skipped, [{ path: 'a.js', reason: 'long-line', line: 2 }]);
    assert.equal(document.coverage.complete, false);
    assert.equal(document.coverage.filesScanned, 1);
  });

  await step('no applicable rules is recorded without marking coverage incomplete', async () => {
    const dir = join(temp, 'noapply');
    const packs = join(temp, 'packs-sol');
    await mkdir(dir);
    await mkdir(packs);
    await writeFile(join(packs, 'only.mjs'), `export default [{ id: 'only/mark', title: 'Mark',
      severity: 'low', languages: ['solidity'], pattern: /MARK/u, advice: 'Review it.' }];\n`);
    await writeFile(join(dir, 'notes.txt'), 'MARK\n');
    await writeFile(join(dir, 'a.sol'), 'MARK\n');
    const result = cli(dir, '--rules', packs);
    assert.equal(result.status, 0, result.stderr);
    const document = JSON.parse(result.stdout);
    assert.deepEqual(document.findings.map(f => f.path), ['a.sol']);
    assert.deepEqual(document.coverage, {
      complete: true, filesScanned: 1, rulesLoaded: 1,
      skipped: [{ path: 'notes.txt', reason: 'no-applicable-rules' }],
    });
    assert.deepEqual(scannerStderr(result.stderr), []);
  });

  await step('timed child scan of adversarial long Solidity lines completes with visible omissions', async () => {
    const dir = join(temp, 'adversarial');
    await mkdir(dir);
    const seeds = ['require(', 'a.delegatecall{', 'keccak256(', 'a.send(', 'a.approve(',
      'function init() ', 'keccak256(abi.encodePacked('];
    for (const [i, seed] of seeds.entries()) {
      const long = seed.repeat(Math.ceil(400000 / seed.length));
      await writeFile(join(dir, `case${i}.sol`), `${long}\nfunction f() { a.delegatecall(""); }\n`);
    }
    const started = Date.now();
    const result = run([scanner, dir], 30000);
    const elapsed = Date.now() - started;
    assert.equal(result.signal, null, `scan killed after ${elapsed} ms`);
    assert.equal(result.status, 0, result.stderr);
    const document = JSON.parse(result.stdout);
    assert.equal(document.coverage.complete, false);
    assert.equal(document.coverage.filesScanned, seeds.length);
    assert.deepEqual(document.coverage.skipped,
      seeds.map((_, i) => ({ path: `case${i}.sol`, reason: 'long-line', line: 1 })));
    for (let i = 0; i < seeds.length; i++) {
      assert.ok(document.findings.some(f => f.path === `case${i}.sol` && f.line === 2
        && f.rule === 'solidity/delegatecall'), `small match after long line in case${i}.sol`);
    }
    assert.match(result.stderr, /warning: incomplete coverage, 7 omission/u);
    console.log(`  adversarial scan finished in ${elapsed} ms`);
  });

  await step('--out refuses a final symbolic link and leaves its target untouched', async () => {
    const dir = join(temp, 'outlink');
    await mkdir(dir);
    await writeFile(join(dir, 'a.js'), 'eval(x);\n');
    const target = join(temp, 'victim.txt');
    await writeFile(target, 'original\n');
    const link = join(temp, 'link.json');
    await symlink(target, link);
    const result = cli(dir, '--out', link);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /symbolic link/u);
    assert.equal(await readFile(target, 'utf8'), 'original\n');
    const dangling = join(temp, 'dangling.json');
    await symlink(join(temp, 'not-created.txt'), dangling);
    const second = cli(dir, '--out', dangling);
    assert.equal(second.status, 2);
    await assert.rejects(readFile(join(temp, 'not-created.txt')));
  });

  await step('I/O failure still exits 2', async () => {
    const result = cli(join(temp, 'missing-dir'));
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^scan: /mu);
  });

  await step('existing scanner checks: scan.test.mjs and check-core-04.mjs', async () => {
    for (const file of ['auditkit/scan/scan.test.mjs', 'auditkit/scan/check-core-04.mjs']) {
      const result = run([join(repo, file)], 180000);
      assert.equal(result.signal, null, `${file} killed`);
      assert.equal(result.status, 0, `${file} exited ${result.status}\n${result.stdout}\n${result.stderr}`);
      console.log(`  ${file}: exit 0`);
    }
  });

  console.log(`scan-safety-04: ${passed} checks passed`);
} catch (error) {
  console.error(`scan-safety-04: FAILED after ${passed} passing checks`);
  console.error(error?.stack ?? error);
  process.exitCode = 1;
} finally {
  await rm(temp, { recursive: true, force: true });
}
