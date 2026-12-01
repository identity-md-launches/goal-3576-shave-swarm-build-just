import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { report, renderReport, escapeMarkdown } from './report.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fx = (n) => join(here, 'fixtures', n);
const script = join(here, 'report.mjs');
const run = (args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 10_000 });
const load = (n) => JSON.parse(readFileSync(fx(n), 'utf8'));

test('report exports a function named report', () => {
  assert.equal(typeof report, 'function');
});

test('renders what was audited, counts and each finding', () => {
  const md = renderReport(load('inventory.json'), load('findings.json'));
  assert.match(md, /^# Audit report/);
  assert.match(md, /- Inventory root: sample/);
  assert.match(md, /0123456789abcdef0123456789abcdef01234567/);
  assert.match(md, /- Files: 5/);
  assert.match(md, /- Lines: 256/);
  assert.match(md, /\| solidity \| 2 \| 200 \|/);
  assert.match(md, /\| typescript \| 1 \| 40 \|/);
  assert.match(md, /\| other \| 2 \| 16 \|/);
  assert.match(md, /\| source \| 2 \| 160 \|/);
  assert.match(md, /\| test \| 1 \| 80 \|/);
  assert.match(md, /\| config \| 1 \| 6 \|/);
  assert.match(md, /\| doc \| 1 \| 10 \|/);
  assert.doesNotMatch(md, /\| javascript \|/);
  assert.match(md, /\| High \| 1 \|/);
  assert.match(md, /\| Medium \| 1 \|/);
  assert.match(md, /\| Low \| 1 \|/);
  assert.match(md, /\| Info \| 1 \|/);
  assert.match(md, /\| \*\*Total\*\* \| \*\*4\*\* \|/);
  assert.match(md, /### High \(1\)\n\n#### contracts\/Vault\\\.sol\n\n- \*\*solidity\/tx\\-origin\*\*, line 42/);
  assert.match(md, /Advice: Use msg\\\.sender\\\./);
  assert.ok(md.indexOf('### High') < md.indexOf('### Medium'));
  assert.ok(md.indexOf('### Medium') < md.indexOf('### Low'));
  assert.ok(md.indexOf('### Low') < md.indexOf('### Info'));
  assert.match(md, /## What a line scan cannot judge/);
  assert.doesNotMatch(md, /Reviewer's findings/);
  assert.doesNotMatch(md, /empty scan is not a clean audit/);
});

test('excerpts are escaped', () => {
  const md = renderReport(load('inventory.json'), load('findings.json'));
  const line = md.split('\n').find((l) => l.includes('Excerpt: require'));
  assert.ok(line, 'excerpt line present');
  assert.ok(!line.includes('<owner>'), 'no raw HTML');
  assert.ok(line.includes('&lt;owner&gt;'));
  assert.ok(line.includes('\\*not\\*'));
  assert.ok(line.includes('\\|'));
  assert.ok(line.includes('\\[x\\]\\(y\\)'));
  assert.match(md, /PK\\_\\`x\\`/);
  assert.match(md, /\/\/ TODO\\: \\_fix\\_ \\#1/);
});

test('escapeMarkdown keeps text on one line and escapes punctuation', () => {
  assert.equal(escapeMarkdown('a\nb'), 'a\\[U\\+000A\\]b');
  assert.equal(escapeMarkdown('*x*'), '\\*x\\*');
  assert.equal(escapeMarkdown('a\\b'), 'a\\\\b');
  assert.equal(escapeMarkdown('<script>'), '&lt;script&gt;');
  assert.equal(escapeMarkdown(undefined), '');
});

test('no findings: says so and that an empty scan is not a clean audit', () => {
  const md = renderReport(load('inventory.json'), load('empty-findings.json'));
  assert.match(md, /scan emitted zero findings/i);
  assert.match(md, /An empty scan is not a clean audit/);
  assert.match(md, /\| \*\*Total\*\* \| \*\*0\*\* \|/);
});

test('--manual adds the reviewer findings section', () => {
  const md = renderReport(load('inventory.json'), load('findings.json'), load('manual.json'));
  assert.match(md, /## Reviewer's findings/);
  assert.match(md, /manual\/withdraw\\-reentrancy/);
  assert.ok(md.indexOf("## Reviewer's findings") < md.indexOf('## What a line scan cannot judge'));
});

test('null revision is reported as none', () => {
  const inv = { ...load('inventory.json'), revision: null };
  assert.match(renderReport(inv, load('findings.json')), /- Inventory revision: none/);
});

test('CLI writes to stdout with exit 0', () => {
  const r = run(['--inventory', fx('inventory.json'), '--findings', fx('findings.json'), '--manual', fx('manual.json')]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /# Audit report/);
  assert.match(r.stdout, /Reviewer's findings/);
});

test('CLI --out writes the file and nothing to stdout', () => {
  const dir = mkdtempSync(join(tmpdir(), 'auditkit-report-'));
  try {
    const out = join(dir, 'report.md');
    const r = run(['--inventory', fx('inventory.json'), '--findings', fx('findings.json'), '--out', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '');
    assert.match(readFileSync(out, 'utf8'), /## Findings by severity/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI exit 2 for wrong usage', () => {
  assert.equal(run([]).status, 2);
  assert.equal(run(['--inventory', fx('inventory.json')]).status, 2);
  assert.equal(run(['--findings', fx('findings.json')]).status, 2);
  assert.equal(run(['--inventory', fx('inventory.json'), '--findings', fx('findings.json'), '--bogus']).status, 2);
  assert.equal(run(['--inventory', fx('inventory.json'), '--findings']).status, 2);
});

test('CLI exit 2 for unreadable or invalid input', () => {
  assert.equal(run(['--inventory', fx('missing.json'), '--findings', fx('findings.json')]).status, 2);
  assert.equal(run(['--inventory', fx('broken.json'), '--findings', fx('findings.json')]).status, 2);
  assert.equal(run(['--inventory', fx('wrong-schema.json'), '--findings', fx('findings.json')]).status, 2);
  assert.equal(run(['--inventory', fx('inventory.json'), '--findings', fx('inventory.json')]).status, 2);
  assert.equal(run(['--inventory', fx('inventory.json'), '--findings', fx('findings.json'), '--manual', fx('broken.json')]).status, 2);
});

test('report() accepts an options object', () => {
  const r = report({ inventory: fx('inventory.json'), findings: fx('empty-findings.json') });
  assert.equal(r.code, 0);
  assert.match(r.markdown, /not a clean audit/);
  assert.equal(report({ inventory: fx('inventory.json') }).code, 2);
});
