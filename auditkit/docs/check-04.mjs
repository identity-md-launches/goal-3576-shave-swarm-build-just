import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateFindings, validateInventory } from '../report/report.mjs';
import secrets from '../rules/secrets.mjs';
import solidity from '../rules/solidity.mjs';
import web from '../rules/web.mjs';

const kit = fileURLToPath(new URL('../', import.meta.url));
const scratch = fileURLToPath(new URL('../../test/scratch/', import.meta.url));
const readme = readFileSync(join(kit, 'README.md'), 'utf8');
const read = file => readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function example(language, name) {
  const opening = '```' + language + ' ' + name + '\n';
  const sections = readme.split(opening);
  assert.equal(sections.length, 2, `expected one ${name} example`);
  const end = sections[1].indexOf('\n```');
  assert.ok(end >= 0, `unclosed ${name} example`);
  return sections[1].slice(0, end + 1);
}

mkdirSync(scratch, { recursive: true });
const work = mkdtempSync(join(scratch, 'docs-04-'));
const tmp = join(work, 'tmp');
mkdirSync(tmp);
const env = { TMPDIR: tmp, TMP: tmp, TEMP: tmp, PATH: process.env.PATH ?? '' };

function cli(stage, args, expected, cwd = work) {
  const child = spawnSync(process.execPath, [join(kit, stage, stage + '.mjs'), ...args], {
    cwd, env, encoding: 'utf8', timeout: 15_000, maxBuffer: 1024 * 1024,
  });
  const label = `${stage} ${args.join(' ')}`;
  assert.ifError(child.error);
  assert.equal(child.signal, null, label);
  assert.equal(child.status, expected, `${label}\n${child.stderr}\n${child.stdout}`);
  return child;
}

try {
  const project = join(work, 'project');
  const source = join(project, 'src', 'Vault.sol');
  mkdirSync(join(project, 'src'), { recursive: true });
  const original = example('solidity', 'example-source');
  writeFileSync(source, original);

  const blocks = [...readme.matchAll(/^```json ([^\n]+)\n([\s\S]*?)^```$/gm)];
  assert.deepEqual(blocks.map(block => block[1]), ['inventory', 'findings', 'manual']);
  const [inventory, findings, manual] = blocks.map(block => JSON.parse(block[2]));
  validateInventory(inventory);
  validateFindings(findings);
  validateFindings(manual, 'manual findings', { requireSchema: false });
  assert.equal([...readme.matchAll(/^```json\b/gm)].length, blocks.length);
  assert.ok(isAbsolute(inventory.root));
  assert.equal(findings.root, inventory.root);
  assert.equal(inventory.files[0].sha256, digest(original));
  assert.equal(inventory.files[0].bytes, Buffer.byteLength(original));
  const shipped = new Set([...secrets, ...solidity, ...web].map(rule => rule.id));
  assert.equal(findings.coverage.rulesLoaded, shipped.size);
  for (const { rule } of findings.findings) assert.ok(shipped.has(rule), rule);

  // The documented root is illustrative. Compare every other field verbatim.
  const expectedInventory = { ...inventory, root: project };
  const expectedFindings = { ...findings, root: project };
  const inventoryStdout = cli('inventory', ['project'], 0).stdout;
  const scanStdout = cli('scan', ['project', '--fail-on', 'high'], 1).stdout;
  assert.deepEqual(JSON.parse(inventoryStdout), expectedInventory);
  assert.deepEqual(JSON.parse(scanStdout), expectedFindings);
  assert.deepEqual(JSON.parse(cli('scan', ['project'], 0).stdout), expectedFindings);
  assert.equal(cli('scan', ['project', '--out', 'scan.json', '--fail-on', 'medium'], 1).stdout, '');
  assert.deepEqual(json(join(work, 'scan.json')), expectedFindings);

  const out = join(work, 'audit-out');
  const names = ['.auditkit-run.json', 'AUDIT-REPORT.md', 'findings.json', 'inventory.json'];
  function artifacts() {
    assert.deepEqual(readdirSync(out).sort(), names);
    const marker = json(join(out, names[0]));
    assert.equal(marker.schema, 'auditkit-run-output@1');
    assert.deepEqual(Object.keys(marker.files).sort(), names.slice(1));
    for (const name of names.slice(1)) {
      assert.deepEqual(marker.files[name], [digest(readFileSync(join(out, name)))]);
    }
    assert.deepEqual(json(join(out, 'inventory.json')), expectedInventory);
    assert.deepEqual(json(join(out, 'findings.json')), expectedFindings);
    assert.match(read(join(out, 'AUDIT-REPORT.md')), /solidity\/tx\\-origin\\-auth/);
    return names.map(name => read(join(out, name)));
  }

  assert.equal(cli('run', ['./project', '--fail-on', 'high'], 1).stdout, '');
  const previous = artifacts();
  assert.equal(cli('run', ['./project'], 0).stdout, '');
  assert.deepEqual(artifacts(), previous);
  assert.match(cli('run', ['project', '--out', 'project'], 2).stderr, /is the audited folder/);
  const conflict = join(work, 'conflict');
  mkdirSync(conflict);
  writeFileSync(join(conflict, 'findings.json'), 'reviewer notes');
  assert.match(cli('run', ['project', '--out', conflict], 2).stderr, /no matching entry/);
  assert.deepEqual(readdirSync(conflict), ['findings.json']);
  assert.equal(read(join(conflict, 'findings.json')), 'reviewer notes');
  writeFileSync(join(out, 'AUDIT-REPORT.md'), 'edited report');
  assert.match(cli('run', ['project'], 2).stderr, /no matching entry/);
  assert.equal(read(join(out, 'AUDIT-REPORT.md')), 'edited report');
  writeFileSync(join(out, 'AUDIT-REPORT.md'), previous[1]);

  writeFileSync(join(work, 'manual.json'), JSON.stringify(manual));
  const reportArgs = ['--inventory', 'audit-out/inventory.json', '--findings', 'audit-out/findings.json'];
  const report = cli('report', [...reportArgs, '--manual', 'manual.json'], 0).stdout;
  assert.match(report, /## Reviewer's findings[\s\S]+### Unrated \(1\)/);
  assert.ok(report.includes(String.raw`Severity given: \(none\)`));
  assert.match(report, /Git HEAD reference for inventory only/);
  assert.match(report, /Scan snapshot: \*\*unverified\*\*/);
  assert.doesNotMatch(report, /Evidence warnings|Path outside inventory|mismatch/);
  assert.equal(cli('report', [...reportArgs, '--manual', 'manual.json', '--out', 'REVIEW.md'], 0).stdout, '');
  assert.equal(read(join(work, 'REVIEW.md')), report);
  const inconsistent = {
    ...expectedFindings,
    root: join(work, 'different'),
    revision: '0123456789abcdef0123456789abcdef01234567',
    findings: [{ ...expectedFindings.findings[0], path: 'unlisted.sol' }],
    summary: { ...expectedFindings.summary, high: 9 },
  };
  writeFileSync(join(work, 'inconsistent.json'), JSON.stringify(inconsistent));
  const warned = cli('report', [reportArgs[0], reportArgs[1], '--findings', 'inconsistent.json'], 0).stdout;
  assert.match(warned, /Root mismatch/);
  assert.match(warned, /Revision mismatch/);
  assert.match(warned, /Path outside inventory/);
  assert.match(warned, /claims 9, recomputed 1/);
  const invalid = [
    ['--inventory', { ...expectedInventory, files: [{ ...inventory.files[0], path: '../Vault.sol' }] }, /relative file path/],
    ['--findings', { ...expectedFindings, findings: [{ ...findings.findings[0], line: 0 }] }, /positive safe integer/],
    ['--findings', { ...expectedFindings, coverage: { ...findings.coverage, complete: 'yes' } }, /must be a boolean/],
    ['--manual', { findings: [null] }, /must be a JSON object/],
  ];
  for (const [option, body, diagnostic] of invalid) {
    writeFileSync(join(work, 'invalid.json'), JSON.stringify(body));
    const args = reportArgs.map((arg, index) => reportArgs[index - 1] === option ? 'invalid.json' : arg);
    if (option === '--manual') args.push(option, 'invalid.json');
    assert.match(cli('report', args, 2).stderr, diagnostic);
  }

  const suppression = example('solidity', 'suppression');
  writeFileSync(source, suppression);
  const suppressed = JSON.parse(cli('scan', ['project', '--fail-on', 'high'], 0).stdout);
  assert.deepEqual(suppressed, {
    ...expectedFindings, findings: [], summary: { high: 0, medium: 0, low: 0, info: 0 },
  });
  assert.equal(cli('run', ['project', '--fail-on', 'high'], 0).stdout, '');
  assert.deepEqual(json(join(out, 'findings.json')), suppressed);
  assert.match(read(join(out, 'AUDIT-REPORT.md')), /An empty scan is not a clean audit/);
  // Inline does not apply to the following line. The final directive has
  // a different ID. Use CR and CRLF to compare inventory and scan coordinates.
  writeFileSync(source, suppression.trimEnd().replaceAll('\n', '\r') +
    '\r\nrequire(tx.origin == owner);\rrequire(tx.origin == owner); // auditkit-ignore solidity/tx-origin\r');
  const nearMisses = JSON.parse(cli('scan', ['project', '--fail-on', 'high'], 1).stdout);
  assert.deepEqual(nearMisses.findings.map(hit => [hit.rule, hit.line]), [
    ['solidity/tx-origin-auth', 5], ['solidity/tx-origin-auth', 6],
  ]);
  assert.equal(JSON.parse(cli('inventory', ['project'], 0).stdout).files[0].lines, 6);
  writeFileSync(source, original);

  const secretLine = 'const password = "synthetic-docs-marker"; eval(source);';
  writeFileSync(join(work, 'project', 'src', 'Redaction.js'),
    secretLine + ' // auditkit-ignore secrets/hardcoded-password\n');
  const redacted = cli('scan', ['project'], 0).stdout;
  assert.doesNotMatch(redacted, /synthetic-docs-marker/);
  assert.deepEqual(JSON.parse(redacted).findings.filter(hit => hit.path === 'src/Redaction.js')
    .map(hit => [hit.rule, hit.excerpt]), [['web/eval', '[REDACTED]']]);
  rmSync(join(work, 'project', 'src', 'Redaction.js'));

  const packs = join(work, 'packs');
  mkdirSync(packs);
  const pack = example('js', 'custom-pack');
  writeFileSync(join(packs, 'example.mjs'), pack);
  writeFileSync(join(packs, 'never.test.mjs'), 'throw new Error("test module imported");');
  writeFileSync(join(packs, 'empty.mjs'), 'export default [];');
  const scanCustom = ['project', '--rules', packs, '--fail-on', 'high'];
  const custom = JSON.parse(cli('scan', scanCustom, 0).stdout);
  assert.deepEqual(custom, { ...suppressed, coverage: { ...suppressed.coverage, rulesLoaded: 1 } });
  writeFileSync(source, original + '// REVIEW_MARKER\n');
  const customHit = JSON.parse(cli('scan', scanCustom, 0).stdout);
  assert.deepEqual(customHit.findings.map(hit => [hit.rule, hit.severity, hit.line]), [
    ['example/review-marker', 'info', 2],
  ]);
  writeFileSync(source, original);
  writeFileSync(join(packs, 'bad.MJS'), pack);
  assert.match(cli('scan', scanCustom, 2).stderr, /uppercase \.MJS/);
  rmSync(join(packs, 'bad.MJS'));
  symlinkSync('example.mjs', join(packs, 'linked.test.mjs'));
  assert.match(cli('scan', scanCustom, 2).stderr, /symbolic links/);
  rmSync(join(packs, 'linked.test.mjs'));
  rmSync(join(packs, 'example.mjs'));
  assert.match(cli('scan', scanCustom, 2).stderr, /no production rules/);

  cli('inventory', ['project', '--fail-on', 'high'], 2);
  cli('scan', ['project', '--manual', 'manual.json'], 2);
  cli('report', [...reportArgs, '--fail-on', 'high'], 2);
  cli('run', ['project', '--rules', packs], 2);
  for (const stage of ['inventory', 'scan', 'run']) cli(stage, ['missing'], 2);

  const nested = join(project, 'nested', 'generated');
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, 'Hit.sol'), original);
  const inside = join(project, 'generated');
  cli('run', ['project', '--out', inside], 0);
  cli('run', ['project', '--out', inside], 0);
  assert.deepEqual(json(join(inside, 'inventory.json')).files.map(file => file.path),
    ['nested/generated/Hit.sol', 'src/Vault.sol']);
  assert.deepEqual(json(join(inside, 'findings.json')), expectedFindings);
  symlinkSync(source, join(project, 'src', 'Linked.sol'));
  const sameNameFile = join(project, 'src', 'excluded');
  mkdirSync(join(project, 'nested', 'excluded'));
  writeFileSync(join(project, 'nested', 'excluded', 'Hit.sol'), original);
  writeFileSync(sameNameFile, '');
  const exact = ['project', '--skip', 'generated', '--skip', 'nested/excluded'];
  const withSameName = JSON.parse(cli('inventory', exact, 0).stdout);
  assert.deepEqual(withSameName.files.map(file => file.path), ['src/Vault.sol', 'src/excluded']);
  assert.deepEqual(JSON.parse(cli('scan', exact, 0).stdout), expectedFindings);
  rmSync(sameNameFile);
  rmSync(join(project, 'nested', 'excluded'), { recursive: true });

  const long = join(project, 'src', 'Long.sol');
  writeFileSync(long, ' '.repeat(4097) + '\n' + original);
  writeFileSync(join(project, 'src', 'Binary.sol'), Buffer.from([0]));
  writeFileSync(join(project, 'src', 'Invalid.sol'), Buffer.from([0xc3, 0x28]));
  writeFileSync(join(project, 'src', 'Oversized.sol'), Buffer.alloc(2_097_153, 32));
  const limitedRun = cli('scan', ['project', '--skip', 'generated', '--fail-on', 'high'], 1);
  assert.match(limitedRun.stderr, /incomplete coverage/);
  const limited = JSON.parse(limitedRun.stdout);
  assert.deepEqual(limited.coverage, {
    complete: false, filesScanned: 2, rulesLoaded: shipped.size,
    skipped: [
      { path: 'src/Binary.sol', reason: 'binary' },
      { path: 'src/Invalid.sol', reason: 'invalid-utf8' },
      { path: 'src/Long.sol', reason: 'long-line', line: 1 },
      { path: 'src/Oversized.sol', reason: 'oversized' },
    ],
  });
  assert.deepEqual(limited.findings.map(hit => [hit.path, hit.line]), [
    ['src/Long.sol', 2], ['src/Vault.sol', 1],
  ]);
  writeFileSync(long, '');
  writeFileSync(source, '');
  assert.match(cli('scan', ['project', '--skip', 'generated', '--fail-on', 'info'], 0).stderr,
    /incomplete coverage/);

  console.log('README examples and CLI regressions passed. Tests do not certify security.');
} finally {
  rmSync(work, { recursive: true, force: true });
}
