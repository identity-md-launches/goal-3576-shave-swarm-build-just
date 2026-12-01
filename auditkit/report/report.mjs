#!/usr/bin/env node
// auditkit report stage: inventory JSON + findings JSON (+ optional reviewer
// findings JSON) -> one Markdown report.
//
//   node auditkit/report/report.mjs --inventory file --findings file [--manual file] [--out file]
//
// Exit status: 0 on success; 2 for wrong usage or unreadable / invalid input.
// Standard library only.

import {
  lstatSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SEVERITIES = ['high', 'medium', 'low', 'info'];
export const LANGUAGES = ['solidity', 'javascript', 'typescript', 'other'];
export const ROLES = ['source', 'test', 'config', 'doc', 'other'];
const INVENTORY_SCHEMA = 'auditkit-inventory@1';
const FINDINGS_SCHEMA = 'auditkit-findings@1';
const USAGE =
  'usage: node auditkit/report/report.mjs --inventory file --findings file [--manual file] [--out file]';

export class UsageError extends Error {}
export class InputError extends Error {}

/** Escape text so Markdown renders it literally (one line, no HTML). */
export function escapeMarkdown(value) {
  const s = String(value ?? '')
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Z}]/gu,
      (c) => c === ' ' ? c : `[U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return s.replace(/[\\`*_{}\[\]()#+\-.!|~=:]/g, (c) => '\\' + c);
}

function cap(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Parse argv (without node and script). Throws UsageError. */
export function parseArgs(argv) {
  const opts = {};
  const names = { '--inventory': 'inventory', '--findings': 'findings', '--manual': 'manual', '--out': 'out' };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let val;
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq > 0) {
      val = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }
    if (arg === '--help' || arg === '-h') throw new UsageError(USAGE);
    const key = names[arg];
    if (!key) throw new UsageError(`unknown argument: ${arg}`);
    if (val === undefined) val = argv[++i];
    if (typeof val !== 'string' || val === '') throw new UsageError(`${arg} needs a file`);
    if (opts[key] !== undefined) throw new UsageError(`${arg} given twice`);
    opts[key] = val;
  }
  if (!opts.inventory) throw new UsageError('--inventory is required');
  if (!opts.findings) throw new UsageError('--findings is required');
  return opts;
}

function readJson(file, what) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    throw new InputError(`cannot read ${what} ${file}: ${e.code || e.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new InputError(`${what} ${file} is not valid JSON: ${e.message}`);
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireRecord(value, field) {
  if (!isRecord(value)) throw new InputError(`${field} must be a JSON object`);
}

function requireArray(value, field) {
  if (!Array.isArray(value)) throw new InputError(`${field} must be an array`);
}

function requireString(value, field, nonempty = false) {
  if (typeof value !== 'string' || (nonempty && value.length === 0)) {
    throw new InputError(`${field} must be a ${nonempty ? 'nonempty ' : ''}string`);
  }
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function requireCount(value, field) {
  if (!isCount(value)) throw new InputError(`${field} must be a nonnegative safe integer`);
}

function requireCoordinate(value, field) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new InputError(`${field} must be a positive safe integer`);
  }
}

function validateMetadata(doc, field) {
  if (doc.root !== undefined) requireString(doc.root, `${field}.root`, true);
  if (doc.revision !== undefined && doc.revision !== null) {
    requireString(doc.revision, `${field}.revision`, true);
  }
}

function requireRelativePath(path, field) {
  requireString(path, field, true);
  // Producers emit slash-delimited relative paths. A backslash can be part
  // of a POSIX filename. Reject drive-absolute and UNC paths.
  if (/^(?:[a-z]:[\\/]|\\\\)/i.test(path) || path.includes('\0')
      || path.split('/').some(part => part === '' || part === '.' || part === '..')) {
    throw new InputError(`${field} must be a relative file path`);
  }
}

export function validateInventory(inv, what = 'inventory') {
  requireRecord(inv, what);
  if (inv.schema !== INVENTORY_SCHEMA) throw new InputError(`${what}.schema must be ${INVENTORY_SCHEMA}`);
  validateMetadata(inv, what);
  requireArray(inv.files, `${what}.files`);
  const seen = new Set();
  for (const [index, file] of inv.files.entries()) {
    const field = `${what}.files[${index}]`;
    requireRecord(file, field);
    requireRelativePath(file.path, `${field}.path`);
    if (seen.has(file.path)) throw new InputError(`${field}.path duplicates an inventory path`);
    seen.add(file.path);
    for (const key of ['language', 'role', 'sha256']) {
      if (file[key] !== undefined) requireString(file[key], `${field}.${key}`);
    }
    for (const key of ['lines', 'bytes']) requireCount(file[key], `${field}.${key}`);
  }
  return inv;
}

function validateCoverage(coverage, field) {
  requireRecord(coverage, field);
  if (typeof coverage.complete !== 'boolean') throw new InputError(`${field}.complete must be a boolean`);
  for (const key of ['filesScanned', 'rulesLoaded']) requireCount(coverage[key], `${field}.${key}`);
  requireArray(coverage.skipped, `${field}.skipped`);
  for (const [index, skip] of coverage.skipped.entries()) {
    const entry = `${field}.skipped[${index}]`;
    requireRecord(skip, entry);
    requireRelativePath(skip.path, `${entry}.path`);
    requireString(skip.reason, `${entry}.reason`, true);
    if (skip.line !== undefined) requireCoordinate(skip.line, `${entry}.line`);
  }
}

// Scans require the schema and all producer fields. Manual findings may omit them.
export function validateFindings(doc, what = 'findings', { requireSchema = true } = {}) {
  requireRecord(doc, what);
  if ((requireSchema || doc.schema !== undefined) && doc.schema !== FINDINGS_SCHEMA) {
    throw new InputError(`${what}.schema must be ${FINDINGS_SCHEMA}`);
  }
  validateMetadata(doc, what);
  requireArray(doc.findings, `${what}.findings`);
  for (const [index, finding] of doc.findings.entries()) {
    const field = `${what}.findings[${index}]`;
    requireRecord(finding, field);
    for (const key of ['path', 'rule', 'severity', 'title', 'excerpt', 'advice']) {
      if (requireSchema || finding[key] !== undefined) {
        const nonempty = requireSchema && (key === 'path' || key === 'rule' || key === 'severity');
        requireString(finding[key], `${field}.${key}`, nonempty);
      }
    }
    if (requireSchema || finding.line !== undefined) requireCoordinate(finding.line, `${field}.line`);
    if (finding.column !== undefined) requireCoordinate(finding.column, `${field}.column`);
  }
  if (requireSchema && doc.coverage !== undefined) validateCoverage(doc.coverage, `${what}.coverage`);
  return doc;
}

function normSeverity(s) {
  const v = (s ?? '').toLowerCase();
  return SEVERITIES.includes(v) ? v : 'unrated';
}

function compareFindings(a, b) {
  const pa = a.path ?? '', pb = b.path ?? '';
  if (pa !== pb) return pa < pb ? -1 : 1;
  const la = a.line ?? 0, lb = b.line ?? 0;
  if (la !== lb) return la - lb;
  const ra = a.rule ?? '', rb = b.rule ?? '';
  return ra < rb ? -1 : ra > rb ? 1 : 0;
}

export function countBySeverity(findings) {
  const counts = { high: 0, medium: 0, low: 0, info: 0, unrated: 0 };
  for (const f of findings) counts[normSeverity(f.severity)]++;
  return counts;
}

function tally(files, key, known) {
  const out = new Map(known.map((k) => [k, { files: 0, lines: 0n, bytes: 0n }]));
  for (const f of files) {
    const k = typeof f[key] === 'string' && f[key] ? f[key] : 'other';
    if (!out.has(k)) out.set(k, { files: 0, lines: 0n, bytes: 0n });
    const t = out.get(k);
    t.files++;
    t.lines += BigInt(f.lines);
    t.bytes += BigInt(f.bytes);
  }
  return out;
}

function tallyTable(title, rows) {
  const lines = [`| ${title} | Files | Lines |`, '|---|---:|---:|'];
  let files = 0, total = 0n;
  for (const [k, t] of rows) {
    if (t.files === 0) continue;
    lines.push(`| ${escapeMarkdown(k)} | ${t.files} | ${t.lines} |`);
    files += t.files;
    total += t.lines;
  }
  lines.push(`| **Total** | **${files}** | **${total}** |`);
  return lines;
}

function renderFindingList(out, findings, inventoryPaths) {
  const groups = [...SEVERITIES, 'unrated'];
  for (const sev of groups) {
    const list = findings.filter((f) => normSeverity(f.severity) === sev).sort(compareFindings);
    if (list.length === 0) continue;
    out.push(`### ${cap(sev)} (${list.length})`, '');
    let path = null;
    for (const f of list) {
      const p = f.path ?? '';
      if (p !== path) {
        path = p;
        out.push(`#### ${p ? escapeMarkdown(p) : '(no path)'}`, '');
        if (p && !inventoryPaths.has(p)) out.push('**Path outside inventory.**', '');
      }
      const line = f.line === undefined ? 'no line' : `line ${f.line}`;
      const rule = f.rule ? escapeMarkdown(f.rule) : '(no rule)';
      const title = f.title ? ` — ${escapeMarkdown(f.title)}` : '';
      out.push(`- **${rule}**, ${line}${title}`);
      if (sev === 'unrated') out.push(`  - Severity given: ${escapeMarkdown(f.severity ?? '(none)')}`);
      if (f.excerpt) {
        const excerpt = f.rule?.startsWith('secrets/') ? '[REDACTED]' : f.excerpt.slice(0, 200);
        out.push(`  - Excerpt: ${escapeMarkdown(excerpt)}`);
      }
      out.push(`  - Advice: ${f.advice ? escapeMarkdown(f.advice) : '(none given)'}`);
    }
    out.push('');
  }
}

export const LIMITS = [
  'Logic and intent: whether the code does what its authors meant, and whether the specification itself is sound.',
  'Access control as a whole: who can reach each privileged path across functions, contracts and upgrades.',
  'State across calls: reentrancy through other contracts, ordering, front-running and MEV, and invariants that span transactions.',
  'Economics: price and oracle manipulation, flash-loan attacks, rounding drift and incentive design.',
  'Code split across lines or files: a pattern broken over several lines, inherited or imported behaviour, and generated code.',
  'Dependencies, compiler and deployment: library versions, compiler bugs, constructor arguments, proxies and on-chain configuration.',
  'False positives and false negatives: a match is a lead to check by hand, and a missing match proves nothing.',
];

function checkCount(warnings, field, supplied, expected) {
  if (!isCount(supplied)) {
    warnings.push(`${field} is invalid (expected a nonnegative safe integer)`);
  } else if (BigInt(supplied) !== BigInt(expected)) {
    warnings.push(`${field} claims ${supplied}, recomputed ${expected}`);
  }
}

function checkBuckets(warnings, field, supplied, expected) {
  if (!isRecord(supplied)) {
    warnings.push(`${field} is invalid (expected an object)`);
    return;
  }
  for (const [key, count] of Object.entries(supplied)) {
    if (!Object.hasOwn(expected, key)) {
      warnings.push(`${field}.${key} is unexpected`);
    } else {
      checkCount(warnings, `${field}.${key}`, count, expected[key]);
    }
  }
}

const EMPTY_TALLY = { files: 0, lines: 0n, bytes: 0n };

function checkInventoryTotals(warnings, totals, computed, byLanguage) {
  if (totals === undefined) return;
  if (!isRecord(totals)) {
    warnings.push('inventory.totals is invalid (expected an object)');
    return;
  }
  for (const [key, value] of Object.entries(totals)) {
    const field = `inventory.totals.${key}`;
    if (key !== 'byLanguage') {
      if (Object.hasOwn(computed, key)) checkCount(warnings, field, value, computed[key]);
      else warnings.push(`${field} is unexpected`);
    } else if (!isRecord(value)) {
      warnings.push(`${field} is invalid (expected an object)`);
    } else {
      for (const [language, bucket] of Object.entries(value)) {
        const expected = byLanguage.get(language) ?? EMPTY_TALLY;
        // The legacy report fixture used a single line count per language.
        if (typeof bucket === 'number') checkCount(warnings, `${field}.${language}`, bucket, expected.lines);
        else {
          checkBuckets(warnings, `${field}.${language}`, bucket, expected);
          if (!isRecord(bucket)) continue;
          for (const count of ['files', 'lines']) {
            if (!Object.hasOwn(bucket, count)) warnings.push(`${field}.${language}.${count} is missing`);
          }
        }
      }
    }
  }
}

function checkSummary(warnings, field, summary, counts) {
  if (summary === undefined) return;
  checkBuckets(warnings, field, summary, counts);
  if (!isRecord(summary)) return;
  for (const [severity, count] of Object.entries(counts)) {
    if (count > 0 && !Object.hasOwn(summary, severity)) {
      warnings.push(`${field}.${severity} is missing, recomputed ${count}`);
    }
  }
}

function evidenceMetadata(out, label, doc) {
  const revision = doc.revision === undefined ? '(unreported)' : doc.revision ?? 'none (explicit null)';
  out.push(`- ${label} root: ${escapeMarkdown(doc.root ?? '(unreported)')}`);
  out.push(`- ${label} revision: ${escapeMarkdown(revision)}${label === 'Inventory' ? ' (Git HEAD reference for inventory only)' : ' (as supplied)'}`);
}

function evidenceMismatch(out, evidence) {
  for (const key of ['root', 'revision']) {
    const reported = evidence.filter(([, doc]) => doc[key] !== undefined);
    for (const [index, [label, doc]] of reported.entries()) {
      for (const [previous, other] of reported.slice(0, index)) {
        if (doc[key] !== other[key]) out.push(`- **${cap(key)} mismatch** between ${previous} and ${label}.`);
      }
    }
  }
}

function renderCoverage(out, coverage) {
  out.push('## Scan coverage', '');
  if (!coverage) {
    out.push('Coverage unavailable in this scan JSON. Evaluated files, skipped items and caps are unreported.', '');
    return;
  }
  out.push(
    `- Producer coverage status: ${coverage.complete ? 'complete within its configured scan scope' : '**incomplete**'}.`,
    `- Files with evaluated lines: ${coverage.filesScanned}. Rules loaded: ${coverage.rulesLoaded}.`,
    '- Current scanner caps: 2,097,152 bytes per file and 4,096 UTF-16 code units per line.',
    '- Scanner exclusions and skip configuration can limit scope beyond the reported omissions.',
    `- Reported skipped items: ${coverage.skipped.length}.`,
  );
  for (const skip of coverage.skipped) {
    const location = skip.line === undefined ? '' : `, line ${skip.line}`;
    out.push(`  - ${escapeMarkdown(skip.path)}${location} — ${escapeMarkdown(skip.reason)}`);
  }
  out.push('');
}

/** Pure renderer: validates evidence and returns the Markdown text. */
export function renderReport(inventory, findingsDoc, manualDoc = null) {
  validateInventory(inventory);
  validateFindings(findingsDoc);
  if (manualDoc !== null) validateFindings(manualDoc, 'manual findings', { requireSchema: false });

  const files = [...inventory.files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const findings = findingsDoc.findings;
  const inventoryPaths = new Set(files.map(file => file.path));
  const totals = { files: files.length, lines: 0n, bytes: 0n };
  for (const file of files) {
    totals.lines += BigInt(file.lines);
    totals.bytes += BigInt(file.bytes);
  }
  const byLanguage = tally(files, 'language', LANGUAGES);
  const counts = countBySeverity(findings);
  const warnings = [];
  checkInventoryTotals(warnings, inventory.totals, totals, byLanguage);
  const evidence = [['Inventory', inventory], ['Scan', findingsDoc]];
  if (manualDoc) evidence.push(['Manual', manualDoc]);
  const manualCounts = manualDoc ? countBySeverity(manualDoc.findings) : null;
  checkSummary(warnings, 'findings.summary', findingsDoc.summary, counts);
  if (manualDoc) checkSummary(warnings, 'manual findings.summary', manualDoc.summary, manualCounts);

  const out = [
    '# Audit report', '',
    '> First-pass report produced by auditkit from a line-by-line pattern scan. It points a reviewer at code to read; it is not an audit opinion.',
    '',
  ];
  if (warnings.length) {
    out.push('## Evidence warnings', '', '**Supplied aggregates disagree or are invalid. The tables use counts recomputed from the records.**', '');
    for (const warning of warnings) out.push(`- ${escapeMarkdown(warning)}`);
    out.push('');
  }

  out.push('## Evidence scope', '');
  for (const [label, doc] of evidence) evidenceMetadata(out, label, doc);
  evidenceMismatch(out, evidence);
  out.push(
    '- Inventory counts and hashes describe working-tree data recorded by the inventory.',
    '- Scan snapshot: **unverified**. The report cannot establish that the scan evaluated the inventoried bytes.',
    '- Inventory tables describe the file list. Scan coverage is reported separately.',
    '- Excerpts for `secrets/*` findings are masked. Other report text may still contain sensitive information.',
    `- Files: ${totals.files}`,
    `- Lines: ${totals.lines}`,
    `- Bytes: ${totals.bytes}`,
    '',
    '### By language', '',
  );
  for (const row of tallyTable('Language', byLanguage)) out.push(row);
  out.push('', '### By role', '');
  for (const row of tallyTable('Role', tally(files, 'role', ROLES))) out.push(row);
  out.push('');
  renderCoverage(out, findingsDoc.coverage);

  // Counts
  out.push('## Findings by severity', '');
  out.push('| Severity | Count |', '|---|---:|');
  for (const s of SEVERITIES) out.push(`| ${cap(s)} | ${counts[s]} |`);
  if (counts.unrated) out.push(`| Unrated | ${counts.unrated} |`);
  out.push(`| **Total** | **${findings.length}** |`, '');

  // Findings
  out.push('## Findings', '');
  if (findings.length === 0) {
    out.push(
      warnings.length
        ? 'The scan records contain zero findings. See the evidence warnings above.'
        : 'The scan emitted zero findings.',
      '',
      '**An empty scan is not a clean audit.** Zero emissions can reflect scope, skips or suppression. Logic, access control and economics still need manual review.',
      '',
    );
  } else {
    renderFindingList(out, findings, inventoryPaths);
  }

  // Reviewer findings
  if (manualDoc) {
    const mf = manualDoc.findings;
    const mc = manualCounts;
    out.push("## Reviewer's findings", '');
    out.push(
      `Findings from a manual review: ${SEVERITIES.map((s) => `${mc[s]} ${s}`).join(', ')}${mc.unrated ? `, ${mc.unrated} unrated` : ''}.`,
      '',
    );
    if (mf.length === 0) {
      out.push(warnings.length
        ? 'The manual records contain zero findings. See the evidence warnings above.'
        : 'The reviewer recorded zero findings.', '');
    } else renderFindingList(out, mf, inventoryPaths);
  }

  // Limits
  out.push('## What a line scan cannot judge', '');
  out.push('Each rule is a regular expression tried against one line at a time. It cannot judge:', '');
  for (const l of LIMITS) out.push(`- ${l}`);
  out.push('');
  return out.join('\n');
}

/**
 * report(argvOrOptions) -> { code, markdown?, error? }
 * Accepts an argv array (as on the command line) or an options object
 * {inventory, findings, manual, out}. Writes to opts.out when given;
 * otherwise the caller (CLI) prints markdown.
 */
export function report(input = []) {
  let opts;
  try {
    opts = Array.isArray(input) ? parseArgs(input) : parseArgs(objectToArgv(input));
  } catch (e) {
    if (e instanceof UsageError) return { code: 2, error: e.message.startsWith('usage:') ? e.message : `${e.message}\n${USAGE}` };
    throw e;
  }
  try {
    const inv = readJson(opts.inventory, 'inventory');
    const fnd = readJson(opts.findings, 'findings');
    const man = opts.manual ? readJson(opts.manual, 'manual findings') : null;
    if (opts.manual && man === null) throw new InputError('manual findings must be a JSON object');
    const markdown = renderReport(inv, fnd, man);
    if (opts.out) {
      try {
        writeReport(opts.out, markdown);
      } catch (e) {
        return { code: 2, error: `cannot write ${opts.out}: ${e.code || e.message}` };
      }
    }
    return { code: 0, markdown };
  } catch (e) {
    if (e instanceof InputError) return { code: 2, error: e.message };
    throw e;
  }
}

function writeReport(path, markdown) {
  const absolute = resolve(path);
  const parent = realpathSync(dirname(absolute));
  const destination = join(parent, basename(absolute));
  const stat = lstatSync(destination, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw new Error('output is a symbolic link');
  if (stat && !stat.isFile()) throw new Error('output is not a regular file');

  const temp = mkdtempSync(join(parent, '.report-'));
  try {
    const staged = join(temp, 'output');
    writeFileSync(staged, markdown, { flag: 'wx', mode: 0o600 });
    // Replacing the entry avoids writing through links introduced after lstat.
    renameSync(staged, destination);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function objectToArgv(o) {
  const a = [];
  for (const k of ['inventory', 'findings', 'manual', 'out']) {
    if (o?.[k] === undefined) continue;
    if (typeof o[k] !== 'string') throw new UsageError(`--${k} needs a file`);
    a.push(`--${k}`, o[k]);
  }
  return a;
}

export function main(argv = process.argv.slice(2)) {
  const r = report(argv);
  if (r.code === 0 && !parseOut(argv)) process.stdout.write(r.markdown);
  if (r.error) process.stderr.write(`report: ${r.error}\n`);
  return r.code;
}

function parseOut(argv) {
  try {
    return parseArgs(argv).out;
  } catch {
    return undefined;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) process.exitCode = main();
