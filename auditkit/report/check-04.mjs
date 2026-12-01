import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeMarkdown, report } from './report.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const scratch = join(root, 'test/scratch');
mkdirSync(scratch, { recursive: true });
const dir = mkdtempSync(join(scratch, 'report-04-'));
const env = { TMPDIR: dir, TMP: dir, TEMP: dir, PATH: process.env.PATH ?? '' };
const fixture = name => join(here, 'fixtures', name + '.json');
const load = name => JSON.parse(readFileSync(fixture(name), 'utf8'));
const inventory = load('inventory');
const scan = load('findings');
const empty = load('empty-findings');
const manual = load('manual');
const valid = { inventory: fixture('inventory'), findings: fixture('findings') };

function run(script, args = [], expected = 0, nodeArgs = []) {
  const result = spawnSync(process.execPath, [...nodeArgs, script, ...args], {
    cwd: root, env, timeout: 30_000, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, expected, `${script}\n${result.stderr}\n${result.stdout.slice(-2000)}`);
  return result;
}

const cli = (args, expected) => run(join(here, 'report.mjs'), args, expected);
const args = ['--inventory', valid.inventory, '--findings', valid.findings];

function doc(name, value) {
  const file = join(dir, name + '.json');
  writeFileSync(file, JSON.stringify(value));
  return file;
}

function rejected(options, field) {
  const result = report(options);
  assert.equal(result.code, 2, field);
  assert.equal(result.markdown, undefined, field);
  assert.ok(result.error.includes(field), result.error);
}

function invalid(kind, value, field) {
  rejected({ ...valid, [kind]: doc('bad', value) }, field);
}

function validateInputs() {
  const coercion = { toString: null, valueOf: null };
  for (const [kind, example, label, list] of [
    ['inventory', inventory, 'inventory', 'files'],
    ['findings', scan, 'findings', 'findings'],
    ['manual', manual, 'manual findings', 'findings'],
  ]) {
    invalid(kind, [], label);
    invalid(kind, null, label);
    invalid(kind, { ...example, schema: [] }, label + '.schema');
    invalid(kind, { ...example, root: coercion }, label + '.root');
    invalid(kind, { ...example, revision: [] }, label + '.revision');
    invalid(kind, { ...example, [list]: {} }, label + '.' + list);
    invalid(kind, { ...example, [list]: [[]] }, label + '.' + list + '[0]');
  }

  for (const path of ['', '/absolute', 'C:\\drive', '\\\\server\\share', 'a/../b', 'a/./b', 'a//b', 'x\0y', []]) {
    invalid('inventory', { ...inventory, files: [{ ...inventory.files[0], path }] }, 'inventory.files[0].path');
  }
  invalid('inventory', { ...inventory, files: [inventory.files[0], inventory.files[0]] }, 'inventory.files[1].path');
  for (const key of ['lines', 'bytes']) {
    for (const value of [-1, 0.5, 2 ** 53, '1', null, [], {}, undefined]) {
      invalid('inventory', { ...inventory, files: [{ ...inventory.files[0], [key]: value }] }, 'inventory.files[0].' + key);
    }
  }
  for (const key of ['language', 'role', 'sha256']) {
    invalid('inventory', { ...inventory, files: [{ ...inventory.files[0], [key]: coercion }] }, 'inventory.files[0].' + key);
  }
  for (const key of ['rule', 'severity', 'title', 'path', 'excerpt', 'advice']) {
    for (const value of [undefined, [], coercion, 1]) {
      invalid('findings', { ...scan, findings: [{ ...scan.findings[0], [key]: value }] }, 'findings.findings[0].' + key);
      if (value !== undefined) invalid('manual', { findings: [{ [key]: value }] }, 'manual findings.findings[0].' + key);
    }
  }
  for (const key of ['line', 'column']) {
    for (const value of [0, -1, 1.5, 2 ** 53, '1', null, []]) {
      invalid('findings', { ...scan, findings: [{ ...scan.findings[0], [key]: value }] }, 'findings.findings[0].' + key);
      invalid('manual', { findings: [{ [key]: value }] }, 'manual findings.findings[0].' + key);
    }
  }
  invalid('findings', { ...scan, findings: [{ ...scan.findings[0], line: undefined }] }, 'findings.findings[0].line');

  const coverage = { complete: true, filesScanned: 0, rulesLoaded: 0, skipped: [] };
  for (const [value, field] of [
    [[], 'coverage'], [{ ...coverage, complete: 'yes' }, 'coverage.complete'],
    [{ ...coverage, filesScanned: -1 }, 'coverage.filesScanned'],
    [{ ...coverage, rulesLoaded: [] }, 'coverage.rulesLoaded'],
    [{ ...coverage, skipped: {} }, 'coverage.skipped'],
    [{ ...coverage, skipped: [[]] }, 'coverage.skipped[0]'],
    [{ ...coverage, skipped: [{ path: '/x', reason: 'binary' }] }, 'coverage.skipped[0].path'],
    [{ ...coverage, skipped: [{ path: 'a', reason: [] }] }, 'coverage.skipped[0].reason'],
    [{ ...coverage, skipped: [{ path: 'a', reason: 'long-line', line: 0 }] }, 'coverage.skipped[0].line'],
  ]) invalid('findings', { ...empty, coverage: value }, 'findings.' + field);

  for (const key of ['inventory', 'findings', 'manual', 'out']) {
    const required = ['inventory', 'findings'].filter(name => name !== key);
    const other = required.flatMap(name => ['--' + name, valid[name]]);
    for (const option of [['--' + key, ''], ['--' + key + '=']]) {
      const result = cli([...other, ...option], 2);
      assert.equal(result.stdout, '');
      assert.ok(result.stderr.includes('--' + key + ' needs a file'));
    }
    rejected({ ...valid, [key]: coercion }, '--' + key);
  }
  const bad = doc('bad-cli', { ...scan, findings: [{ ...scan.findings[0], severity: coercion }] });
  const result = cli(['--inventory', valid.inventory, '--findings', bad], 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /findings\.findings\[0\]\.severity/);
  assert.doesNotMatch(result.stderr, /TypeError/);
}

function evidencePresentation() {
  const clean = cli(args).stdout;
  assert.doesNotMatch(clean, /Evidence warnings/);
  assert.match(clean, /Scan snapshot: \*\*unverified\*\*/);
  assert.match(clean, /Coverage unavailable/);
  const sparse = doc('manual-sparse', { findings: [{}, { severity: 'custom' }] });
  const compatible = cli([...args, '--manual', sparse]).stdout;
  assert.match(compatible, /### Unrated \(2\)/);
  assert.match(compatible, /Severity given: custom/);
  assert.match(compatible, /\(no path\)/);

  const mismatch = doc('inventory-mismatch', {
    ...inventory, root: undefined, revision: null, totals: {
      files: 1, lines: [], bytes: -1, phantom: 0,
      byLanguage: { solidity: { files: 7, lines: -1 }, typescript: 1, other: [], phantom: { bytes: 42 } },
    },
  });
  const contradictory = doc('contradictory', { ...empty, revision: 'scan-ref', summary: { high: 1, low: [], unknown: 0 } });
  const other = doc('manual-other', { root: 'manual-root', revision: 'manual-ref', findings: [], summary: { info: 9, medium: -1 } });
  const md = cli(['--inventory', mismatch, '--findings', contradictory, '--manual', other]).stdout;
  for (const field of [
    'inventory.totals.files', 'inventory.totals.lines', 'inventory.totals.bytes', 'inventory.totals.phantom',
    'inventory.totals.byLanguage.solidity.files', 'inventory.totals.byLanguage.solidity.lines',
    'inventory.totals.byLanguage.typescript', 'inventory.totals.byLanguage.other',
    'inventory.totals.byLanguage.phantom.bytes', 'findings.summary.high', 'findings.summary.low',
    'findings.summary.unknown', 'manual findings.summary.info', 'manual findings.summary.medium',
  ]) assert.ok(md.includes(escapeMarkdown(field)), field);
  assert.ok(md.indexOf('Evidence warnings') < md.indexOf('Evidence scope'));
  assert.match(md, /Inventory root: \\\(unreported\\\)/);
  assert.match(md, /Inventory revision: none.*Git HEAD reference for inventory only/);
  assert.match(md, /Scan root: sample/);
  assert.match(md, /Manual root: manual\\-root/);
  assert.match(md, /Root mismatch\*\* between Scan and Manual/);
  assert.match(md, /Revision mismatch\*\* between Inventory and Scan/);
  assert.match(md, /Revision mismatch\*\* between Scan and Manual/);
  assert.match(md, /working-tree data/);
  assert.match(md, /Files: 5\n- Lines: 256/);
  assert.match(md, /records contain zero findings\. See the evidence warnings/);
  assert.doesNotMatch(md, /scan emitted zero|reviewer recorded zero|No rule matched/i);

  for (const [totals, field] of [[[], 'inventory.totals'], [{ byLanguage: [] }, 'inventory.totals.byLanguage']]) {
    const file = doc('malformed-totals', { ...inventory, totals });
    const output = cli(['--inventory', file, '--findings', doc('bad-summary', { ...empty, summary: [] }),
      '--manual', doc('bad-manual-summary', { findings: [], summary: null })]).stdout;
    for (const key of [field, 'findings.summary', 'manual findings.summary']) {
      assert.ok(output.includes(escapeMarkdown(key) + ' is invalid'), key);
    }
  }

  const partial = doc('partial-summary', { ...scan, summary: { high: 1 } });
  const partialReport = cli(['--inventory', valid.inventory, '--findings', partial]).stdout;
  for (const severity of ['medium', 'low', 'info']) {
    assert.ok(partialReport.includes(escapeMarkdown('findings.summary.' + severity) + ' is missing'));
  }

  const synthetic = {
    ...scan.findings[0], severity: 'high', path: 'outside.sol', rule: 'secrets/fixture',
    excerpt: 'noncredential-fixture-marker', title: 'alpha',
  };
  const exotic = 'x\u0000\u001b\t\r\n\u007f\u0085\u061c\u202e\u2028\u2029\u2066\u00a0<&>*';
  const secured = doc('secured', {
    ...scan, findings: [synthetic, { ...synthetic, title: 'beta' },
      { ...synthetic, rule: 'fixture/text', excerpt: exotic }],
  });
  const manualSecret = doc('manual-secret', { findings: [{ ...synthetic, excerpt: 'manual-fixture-marker' }] });
  const rendered = cli(['--inventory', valid.inventory, '--findings', secured, '--manual', manualSecret]).stdout;
  assert.equal(rendered.match(/Path outside inventory/g)?.length, 2);
  assert.equal(rendered.match(/REDACTED/g)?.length, 3);
  assert.doesNotMatch(rendered, /fixture.marker|fixture\\-marker|[\u0000\u001b\t\r\u007f\u0085\u061c\u202e\u2028\u2029\u2066\u00a0]/u);
  for (const point of ['0000', '001B', '0009', '000D', '000A', '007F', '0085', '061C', '202E', '2028', '2029', '2066', '00A0']) {
    assert.ok(rendered.includes(`\\[U\\+${point}\\]`), point);
  }
  assert.match(rendered, /&lt;&amp;&gt;\\\*/);
  assert.ok(rendered.indexOf('alpha') < rendered.indexOf('beta'), 'stable input order for ties');
  assert.match(rendered, /Other report text may still contain sensitive information/);
}

function realProducers() {
  const subject = join(dir, 'subject');
  const rules = join(dir, 'packs');
  mkdirSync(subject);
  mkdirSync(rules);
  writeFileSync(join(rules, 'fixture.mjs'), `export default [{
    id: 'fixture/marker', title: 'Marker', severity: 'info', languages: ['javascript'],
    pattern: /REPORT_MARKER/u, advice: 'Review marker.',
  }];\n`);
  writeFileSync(join(subject, 'fixture.js'), 'REPORT_MARKER\n' + 'x'.repeat(4097) + '\n');
  writeFileSync(join(subject, 'binary.js'), Buffer.from([0]));
  writeFileSync(join(subject, 'oversized.js'), Buffer.alloc(2097153, 120));
  writeFileSync(join(subject, 'invalid.js'), Buffer.from([0xff]));
  writeFileSync(join(subject, 'README.md'), 'fixture\n');
  writeFileSync(join(subject, 'a:b\\name.txt'), 'fixture\n');
  const inv = join(dir, 'produced-inventory.json');
  const found = join(dir, 'produced-findings.json');
  const inventoryScript = join(root, 'auditkit/inventory/inventory.mjs');
  const scannerScript = join(root, 'auditkit/scan/scan.mjs');
  run(inventoryScript, [subject, '--out', inv]);
  run(scannerScript, [subject, '--rules', rules, '--out', found]);
  let md = cli(['--inventory', inv, '--findings', found]).stdout;
  assert.doesNotMatch(md, /Evidence warnings/);
  assert.match(md, /Inventory revision: none/);
  assert.match(md, /Scan snapshot: \*\*unverified\*\*/);
  assert.match(md, /Producer coverage status: \*\*incomplete\*\*/);
  assert.match(md, /Files with evaluated lines: 1\. Rules loaded: 1\./);
  assert.match(md, /2,097,152 bytes per file and 4,096 UTF-16 code units per line/);
  for (const reason of ['long-line', 'binary', 'oversized', 'invalid-utf8', 'no-applicable-rules']) {
    assert.ok(md.includes(escapeMarkdown(reason)), reason);
  }
  assert.match(md, /fixture\\\.js, line 2/);
  assert.match(md, /\| Info \| 1 \|/);

  writeFileSync(join(subject, 'fixture.js'), 'REPORT_MARKER // auditkit-ignore fixture/marker\n');
  run(inventoryScript, [subject, '--out', inv]);
  run(scannerScript, [subject, '--rules', rules, '--out', found]);
  md = cli(['--inventory', inv, '--findings', found]).stdout;
  assert.match(md, /scan emitted zero findings/);
  assert.match(md, /An empty scan is not a clean audit/);
  assert.doesNotMatch(md, /no rule matched/i);
}

function outputProtection() {
  const target = join(dir, 'target');
  const out = join(dir, 'linked.md');
  writeFileSync(target, 'untouched');
  symlinkSync(target, out);
  const refusal = cli([...args, '--out', out], 2);
  assert.equal(refusal.stdout, '');
  assert.match(refusal.stderr, /symbolic link/);
  assert.equal(readFileSync(target, 'utf8'), 'untouched');
  rmSync(target);
  assert.match(cli([...args, '--out', out], 2).stderr, /symbolic link/);
  rmSync(out);
  writeFileSync(target, 'untouched');
  linkSync(target, out);
  assert.equal(cli([...args, '--out', out]).stdout, '');
  assert.match(readFileSync(out, 'utf8'), /# Audit report/);
  assert.equal(readFileSync(target, 'utf8'), 'untouched');

  const invalidScan = doc('invalid-output-input', { ...scan, findings: [[]] });
  const saved = readFileSync(out, 'utf8');
  assert.equal(cli(['--inventory', valid.inventory, '--findings', invalidScan, '--out', out], 2).stdout, '');
  assert.equal(readFileSync(out, 'utf8'), saved);
  assert.match(cli([...args, '--out', dir], 2).stderr, /not a regular file/);
  assert.match(cli([...args, '--out', join(dir, 'missing', 'out')], 2).stderr, /cannot write/);
}

function largeReports() {
  const size = 60_000;
  const finding = { ...scan.findings[0], excerpt: 'fixture excerpt', advice: 'fixture advice' };
  const findings = Array(size).fill(finding);
  const bigScan = doc('big-scan', { schema: scan.schema, findings });
  const bigManual = doc('big-manual', { findings });
  const out = join(dir, 'large.md');
  cli(['--inventory', valid.inventory, '--findings', bigScan, '--manual', bigManual, '--out', out]);
  const rendered = readFileSync(out, 'utf8');
  assert.equal(rendered.match(/### High \(60000\)/g)?.length, 2);
  assert.equal(rendered.match(/Excerpt: fixture excerpt/g)?.length, size * 2);
  assert.equal(rendered.match(/Advice: fixture advice/g)?.length, size * 2);

  const tallySize = 130_000;
  const bigInventory = doc('big-inventory', {
    schema: inventory.schema,
    files: Array.from({ length: tallySize }, (_, i) => ({
      path: `file${i}`, language: `lang${i}`, role: `role${i}`, lines: 1, bytes: 1,
    })),
  });
  cli(['--inventory', bigInventory, '--findings', fixture('empty-findings'), '--out', out]);
  const tallied = readFileSync(out, 'utf8');
  assert.equal(tallied.match(/^\| lang\d+ \| 1 \| 1 \|$/gm)?.length, tallySize);
  assert.equal(tallied.match(/^\| role\d+ \| 1 \| 1 \|$/gm)?.length, tallySize);
}

try {
  const legacy = run(join(here, 'report.test.mjs'), [], 0, ['--test', '--test-reporter=tap']);
  assert.match(legacy.stdout, /^# pass 12$/m);
  assert.match(legacy.stdout, /^# skipped 0$/m);
  console.log('ok - 12 legacy tests passed');
  for (const [label, check] of [
    ['schema, fields, option syntax and failure exits', validateInputs],
    ['aggregate warnings, provenance, scope, redaction, controls and stable ties', evidencePresentation],
    ['landed inventory and scanner JSON, skips, caps and suppressed findings', realProducers],
    ['output symlinks, atomic replacement and validation failure', outputProtection],
    ['60,000 scanned and 60,000 manual findings and 130,000 language/role buckets', largeReports],
  ]) {
    check();
    console.log(`ok - ${label}`);
  }
  console.log('Report regression checks passed. Tests do not certify security.');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
