#!/usr/bin/env node
// auditkit run: runs inventory, scan and report as child processes and
// writes inventory.json, findings.json and AUDIT-REPORT.md into --out.
//
//   node auditkit/run/run.mjs <dir> [--out folder] [--skip name]... [--fail-on severity]
//
// Exit status: the scan's status (0, or 1 when a finding is at or above
// --fail-on); 2 for wrong usage, unreadable input, a missing stage script,
// or a stage that ends with 2 (or any other unexpected status) or writes nothing.
import { spawn } from 'node:child_process';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const kit = path.resolve(here, '..');

export const SEVERITIES = ['high', 'medium', 'low', 'info'];

export const DEFAULT_SCRIPTS = Object.freeze({
  inventory: path.join(kit, 'inventory', 'inventory.mjs'),
  scan: path.join(kit, 'scan', 'scan.mjs'),
  report: path.join(kit, 'report', 'report.mjs'),
});

const USAGE = 'usage: node auditkit/run/run.mjs <dir> [--out folder] [--skip name] [--fail-on severity]';

export class UsageError extends Error {}

/** Parse command-line arguments (without node and script). */
export function parseArgs(argv) {
  const opts = { dir: undefined, out: 'audit-out', skip: [], failOn: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    let name = a, value;
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    if (eq > 0) { name = a.slice(0, eq); value = a.slice(eq + 1); }
    const take = () => {
      if (value !== undefined) return value;
      if (i + 1 >= argv.length || argv[i + 1] === '') throw new UsageError(`${name} needs a value`);
      return argv[++i];
    };
    if (name === '--out') opts.out = take();
    else if (name === '--skip') opts.skip.push(take());
    else if (name === '--fail-on') opts.failOn = take();
    else if (name === '--help' || name === '-h') throw new UsageError(USAGE);
    else if (a.startsWith('-') && a !== '-') throw new UsageError(`unknown option ${a}`);
    else if (opts.dir === undefined) opts.dir = a;
    else throw new UsageError(`unexpected argument ${a}`);
  }
  if (opts.dir === undefined) throw new UsageError('missing <dir>');
  if (opts.failOn !== undefined && !SEVERITIES.includes(opts.failOn)) {
    throw new UsageError(`--fail-on must be one of ${SEVERITIES.join(', ')}`);
  }
  if (!opts.out) throw new UsageError('--out needs a value');
  return opts;
}

function runChild(node, args, { cwd, stdio, env }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(node, args, { cwd, stdio, env });
    } catch (err) {
      resolve({ status: null, error: err });
      return;
    }
    child.on('error', (err) => resolve({ status: null, error: err }));
    child.on('close', (code, signal) => resolve({ status: code, signal }));
  });
}

/**
 * Run the three stages over `dir`.
 * @param {string} dir folder to audit
 * @param {object} [options]
 * @param {string} [options.out='audit-out'] output folder
 * @param {string[]|string} [options.skip] folder names to skip
 * @param {string} [options.failOn] severity passed to scan as --fail-on
 * @param {{inventory?:string, scan?:string, report?:string}} [options.scripts] stage script paths
 * @param {string} [options.node=process.execPath] Node.js binary
 * @param {string} [options.cwd=process.cwd()] base for relative paths
 * @param {'inherit'|'ignore'|'pipe'} [options.stdio='inherit'] child stdio
 * @param {object} [options.env=process.env] child environment
 * @param {(msg:string)=>void} [options.log] error logger (default stderr)
 * @returns {Promise<{status:number, stages:{name:string,status:number|null}[], files:{inventory:string,findings:string,report:string}, error?:string}>}
 */
export async function run(dir, options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const node = options.node ?? process.execPath;
  const stdio = options.stdio ?? 'inherit';
  const env = options.env ?? process.env;
  const log = options.log ?? ((m) => process.stderr.write(`auditkit run: ${m}\n`));
  const scripts = { ...DEFAULT_SCRIPTS, ...(options.scripts ?? {}) };
  const skip = options.skip == null ? [] : [].concat(options.skip);
  const failOn = options.failOn;
  const outDir = path.resolve(cwd, options.out ?? 'audit-out');
  const files = {
    inventory: path.join(outDir, 'inventory.json'),
    findings: path.join(outDir, 'findings.json'),
    report: path.join(outDir, 'AUDIT-REPORT.md'),
  };
  const stages = [];
  const fail = (error) => { log(error); return { status: 2, stages, files, error }; };

  if (typeof dir !== 'string' || dir === '') return fail('missing <dir>');
  if (failOn !== undefined && !SEVERITIES.includes(failOn)) {
    return fail(`--fail-on must be one of ${SEVERITIES.join(', ')}`);
  }
  const root = path.resolve(cwd, dir);
  try {
    if (!(await stat(root)).isDirectory()) return fail(`not a folder: ${dir}`);
  } catch {
    return fail(`cannot read folder: ${dir}`);
  }
  for (const [name, script] of Object.entries(scripts)) {
    try {
      if (!(await stat(script)).isFile()) return fail(`${name} script is not a file: ${script}`);
    } catch {
      return fail(`cannot find ${name} script: ${script}`);
    }
  }
  try {
    await mkdir(outDir, { recursive: true });
    // Remove outputs of an earlier run so a stage that fails to write is noticed.
    for (const f of Object.values(files)) await rm(f, { force: true });
  } catch (err) {
    return fail(`cannot create output folder ${outDir}: ${err.message}`);
  }

  const skipArgs = skip.flatMap((s) => ['--skip', s]);
  const plan = [
    ['inventory', [scripts.inventory, root, '--out', files.inventory, ...skipArgs]],
    ['scan', [scripts.scan, root, '--out', files.findings, ...skipArgs,
      ...(failOn !== undefined ? ['--fail-on', failOn] : [])]],
    ['report', [scripts.report, '--inventory', files.inventory, '--findings', files.findings,
      '--out', files.report]],
  ];

  let scanStatus = 0;
  for (const [name, args] of plan) {
    const r = await runChild(node, args, { cwd, stdio, env });
    stages.push({ name, status: r.status });
    if (r.error) return fail(`${name} could not start: ${r.error.message}`);
    if (r.status === null) return fail(`${name} was stopped by signal ${r.signal}`);
    if (r.status === 2) return fail(`${name} ended with status 2; stopping`);
    if (name === 'scan') {
      if (r.status !== 0 && r.status !== 1) return fail(`scan ended with status ${r.status}; stopping`);
      scanStatus = r.status;
    }
    if (name !== 'scan' && r.status !== 0) {
      return fail(`${name} ended with status ${r.status}; stopping`);
    }
    const produced = files[name === 'scan' ? 'findings' : name];
    try { await stat(produced); } catch { return fail(`${name} did not write ${produced}; stopping`); }
  }
  return { status: scanStatus, stages, files };
}

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`auditkit run: ${err.message}\n${err.message === USAGE ? '' : USAGE + '\n'}`);
      return 2;
    }
    throw err;
  }
  const result = await run(opts.dir, { out: opts.out, skip: opts.skip, failOn: opts.failOn });
  return result.status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => { process.stderr.write(`auditkit run: ${err?.stack ?? err}\n`); process.exitCode = 2; },
  );
}
