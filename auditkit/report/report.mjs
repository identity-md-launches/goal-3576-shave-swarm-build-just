#!/usr/bin/env node
// auditkit report stage: inventory JSON + findings JSON (+ optional reviewer
// findings JSON) -> one Markdown report.
//
//   node auditkit/report/report.mjs --inventory file --findings file [--manual file] [--out file]
//
// Exit status: 0 on success; 2 for wrong usage or unreadable / invalid input.
// Standard library only.

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
    .replace(/\r\n?|\n/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return s.replace(/[\\`*_{}\[\]()#+\-.!|~=:]/g, (c) => '\\' + c);
}

function cap(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function num(v) {
  return Number.isFinite(v) ? v : 0;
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
    if (val === undefined) {
      val = argv[++i];
      if (val === undefined || val === '') throw new UsageError(`${arg} needs a file`);
    }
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

export function validateInventory(inv, what = 'inventory') {
  if (!inv || typeof inv !== 'object' || Array.isArray(inv)) throw new InputError(`${what} is not a JSON object`);
  if (inv.schema !== INVENTORY_SCHEMA) throw new InputError(`${what} schema is not ${INVENTORY_SCHEMA}`);
  if (!Array.isArray(inv.files)) throw new InputError(`${what} has no files array`);
  for (const f of inv.files) {
    if (!f || typeof f !== 'object' || typeof f.path !== 'string') throw new InputError(`${what} has a file entry without a path`);
  }
  return inv;
}

// Findings: the scan's file must carry the schema; a reviewer's (--manual)
// file may omit it, but if present it must match.
export function validateFindings(doc, what = 'findings', { requireSchema = true } = {}) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new InputError(`${what} is not a JSON object`);
  if (requireSchema ? doc.schema !== FINDINGS_SCHEMA : doc.schema !== undefined && doc.schema !== FINDINGS_SCHEMA)
    throw new InputError(`${what} schema is not ${FINDINGS_SCHEMA}`);
  if (!Array.isArray(doc.findings)) throw new InputError(`${what} has no findings array`);
  for (const f of doc.findings) {
    if (!f || typeof f !== 'object') throw new InputError(`${what} has a finding that is not an object`);
  }
  return doc;
}

function normSeverity(s) {
  const v = String(s ?? '').toLowerCase();
  return SEVERITIES.includes(v) ? v : 'unrated';
}

function compareFindings(a, b) {
  const pa = String(a.path ?? ''), pb = String(b.path ?? '');
  if (pa !== pb) return pa < pb ? -1 : 1;
  const la = num(a.line), lb = num(b.line);
  if (la !== lb) return la - lb;
  const ra = String(a.rule ?? ''), rb = String(b.rule ?? '');
  return ra < rb ? -1 : ra > rb ? 1 : 0;
}

export function countBySeverity(findings) {
  const counts = { high: 0, medium: 0, low: 0, info: 0, unrated: 0 };
  for (const f of findings) counts[normSeverity(f.severity)]++;
  return counts;
}

function tally(files, key, known) {
  const out = new Map(known.map((k) => [k, { files: 0, lines: 0, bytes: 0 }]));
  for (const f of files) {
    const k = typeof f[key] === 'string' && f[key] ? f[key] : 'other';
    if (!out.has(k)) out.set(k, { files: 0, lines: 0, bytes: 0 });
    const t = out.get(k);
    t.files++;
    t.lines += num(f.lines);
    t.bytes += num(f.bytes);
  }
  return [...out].filter(([k, t]) => t.files > 0 || known.includes(k));
}

function tallyTable(title, rows) {
  const lines = [`| ${title} | Files | Lines |`, '|---|---:|---:|'];
  let files = 0, total = 0;
  for (const [k, t] of rows) {
    if (t.files === 0) continue;
    lines.push(`| ${escapeMarkdown(k)} | ${t.files} | ${t.lines} |`);
    files += t.files;
    total += t.lines;
  }
  lines.push(`| **Total** | **${files}** | **${total}** |`);
  return lines;
}

function renderFindingList(findings, headingLevel) {
  const h = '#'.repeat(headingLevel);
  const out = [];
  const groups = [...SEVERITIES, 'unrated'];
  for (const sev of groups) {
    const list = findings.filter((f) => normSeverity(f.severity) === sev).sort(compareFindings);
    if (list.length === 0) continue;
    out.push(`${h} ${cap(sev)} (${list.length})`, '');
    let path = null;
    for (const f of list) {
      const p = String(f.path ?? '');
      if (p !== path) {
        path = p;
        out.push(`${h}# ${p ? escapeMarkdown(p) : '(no path)'}`, '');
      }
      const line = Number.isFinite(f.line) && f.line > 0 ? `line ${f.line}` : 'no line';
      const rule = f.rule ? escapeMarkdown(f.rule) : '(no rule)';
      const title = f.title ? ` — ${escapeMarkdown(f.title)}` : '';
      out.push(`- **${rule}**, ${line}${title}`);
      if (sev === 'unrated') out.push(`  - Severity given: ${escapeMarkdown(f.severity ?? '(none)')}`);
      if (f.excerpt !== undefined && f.excerpt !== null && String(f.excerpt) !== '') {
        out.push(`  - Excerpt: ${escapeMarkdown(String(f.excerpt).trim().slice(0, 200))}`);
      }
      out.push(`  - Advice: ${f.advice ? escapeMarkdown(f.advice) : '(none given)'}`);
    }
    out.push('');
  }
  return out;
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

/** Pure renderer: returns the Markdown text. */
export function renderReport(inventory, findingsDoc, manualDoc = null) {
  const files = [...inventory.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const findings = findingsDoc.findings;
  const out = [];
  out.push('# Audit report', '');
  out.push(
    '> First-pass report produced by auditkit from a line-by-line pattern scan. It points a reviewer at code to read; it is not an audit opinion.',
    '',
  );

  // What was audited
  out.push('## What was audited', '');
  out.push(`- Root: ${escapeMarkdown(inventory.root ?? findingsDoc.root ?? '(unknown)')}`);
  out.push(
    `- Revision: ${inventory.revision ? escapeMarkdown(inventory.revision) : 'none (not a Git checkout, or no commit)'}`,
  );
  const totalLines = files.reduce((s, f) => s + num(f.lines), 0);
  out.push(`- Files: ${files.length}`);
  out.push(`- Lines: ${totalLines}`);
  if (inventory.totals && typeof inventory.totals === 'object') {
    const tf = inventory.totals.files, tl = inventory.totals.lines;
    if ((Number.isFinite(tf) && tf !== files.length) || (Number.isFinite(tl) && tl !== totalLines)) {
      out.push(`- Note: the inventory's totals (${num(tf)} files, ${num(tl)} lines) differ from its file list; the file list is used here.`);
    }
  }
  if (findingsDoc.root !== undefined && inventory.root !== undefined && findingsDoc.root !== inventory.root) {
    out.push(`- Note: the findings were scanned from a different root: ${escapeMarkdown(findingsDoc.root)}`);
  }
  out.push('');
  out.push('### By language', '', ...tallyTable('Language', tally(files, 'language', LANGUAGES)), '');
  out.push('### By role', '', ...tallyTable('Role', tally(files, 'role', ROLES)), '');

  // Counts
  const counts = countBySeverity(findings);
  out.push('## Findings by severity', '');
  out.push('| Severity | Count |', '|---|---:|');
  for (const s of SEVERITIES) out.push(`| ${cap(s)} | ${counts[s]} |`);
  if (counts.unrated) out.push(`| Unrated | ${counts.unrated} |`);
  out.push(`| **Total** | **${findings.length}** |`, '');

  // Findings
  out.push('## Findings', '');
  if (findings.length === 0) {
    out.push(
      'The scan reported no findings.',
      '',
      '**An empty scan is not a clean audit.** No rule matched a line; that says nothing about logic, access control, economics or anything else a line scan cannot see (listed below). The code still needs a manual review.',
      '',
    );
  } else {
    out.push(...renderFindingList(findings, 3));
  }

  // Reviewer findings
  if (manualDoc) {
    const mf = manualDoc.findings;
    const mc = countBySeverity(mf);
    out.push("## Reviewer's findings", '');
    out.push(
      `Findings from a manual review: ${SEVERITIES.map((s) => `${mc[s]} ${s}`).join(', ')}${mc.unrated ? `, ${mc.unrated} unrated` : ''}.`,
      '',
    );
    if (mf.length === 0) out.push('The reviewer recorded no findings.', '');
    else out.push(...renderFindingList(mf, 3));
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
    const inv = validateInventory(readJson(opts.inventory, 'inventory'));
    const fnd = validateFindings(readJson(opts.findings, 'findings'));
    const man = opts.manual
      ? validateFindings(readJson(opts.manual, 'manual findings'), 'manual findings', { requireSchema: false })
      : null;
    const markdown = renderReport(inv, fnd, man);
    if (opts.out) {
      try {
        writeFileSync(resolve(opts.out), markdown);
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

function objectToArgv(o) {
  const a = [];
  for (const k of ['inventory', 'findings', 'manual', 'out']) if (o && o[k] !== undefined) a.push(`--${k}`, String(o[k]));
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
