#!/usr/bin/env node
// auditkit run: runs inventory, scan and report as child processes and
// writes inventory.json, findings.json and AUDIT-REPORT.md into --out.
//
//   node auditkit/run/run.mjs [--out folder] [--skip name]... [--fail-on severity] [--] <dir>
//
// Exit status: the scan's status (0, or 1 when a finding is at or above
// --fail-on); 2 for wrong usage, unreadable input, a refused output folder,
// a missing stage script, a stage that ends with 2 (or any other unexpected
// status) or writes nothing, or a run stopped by SIGINT/SIGTERM.
//
// Output lifecycle (see REVIEW-04.md):
// - Stages write into a fresh staging folder `<out>/.auditkit-run-staging-*`.
//   Nothing in <out> is replaced until all three stages have succeeded; on any
//   failure the staging folder is removed and earlier outputs stay as they were.
// - Generated files are owned through the marker `<out>/.auditkit-run.json`
//   (schema "auditkit-run-output@1"), which lists the sha256 of every file the
//   runner published. An existing inventory.json, findings.json or
//   AUDIT-REPORT.md is replaced only when the marker lists its exact bytes;
//   a name alone never proves ownership. Otherwise the run stops with 2 before
//   writing anything.
// - Publication renames one file at a time. It is not a multi-file
//   transaction: while publishing, the marker lists both the old and the new
//   hash of each file, so a run interrupted mid-publication leaves files the
//   next run still recognises as owned and can safely replace.
// - The output folder may not be the audited folder, and neither it nor any
//   of its ancestors below the working directory may be a symbolic link.
// - When the output folder lies inside the audited folder it is passed to
//   both inventory and scan as an exact relative --skip.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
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

/** Name of the ownership marker written beside the generated files. */
export const MARKER = '.auditkit-run.json';
export const MARKER_SCHEMA = 'auditkit-run-output@1';
/** Prefix of the per-run staging folder inside the output folder. */
export const STAGING_PREFIX = '.auditkit-run-staging-';
/** File names the runner publishes into the output folder. */
export const OUTPUT_NAMES = Object.freeze({
  inventory: 'inventory.json',
  findings: 'findings.json',
  report: 'AUDIT-REPORT.md',
});

const USAGE = 'usage: node auditkit/run/run.mjs [--out folder] [--skip name] [--fail-on severity] [--] <dir>';

export class UsageError extends Error {}

/** Parse command-line arguments (without node and script). */
export function parseArgs(argv) {
  const opts = { dir: undefined, out: 'audit-out', skip: [], failOn: undefined };
  const positional = (a) => {
    if (opts.dir === undefined) opts.dir = a;
    else throw new UsageError(`unexpected argument ${a}`);
  };
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    if (a === '--') {
      for (const rest of argv.slice(i + 1)) positional(String(rest));
      break;
    }
    let name = a, value;
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    if (eq > 0) { name = a.slice(0, eq); value = a.slice(eq + 1); }
    const take = () => {
      if (value === undefined) {
        // A missing value, or the next option taken as one, is a usage error.
        if (i + 1 >= argv.length) throw new UsageError(`${name} needs a value`);
        value = String(argv[++i]);
        if (value.startsWith('-') && value !== '-') throw new UsageError(`${name} needs a value`);
      }
      if (value === '') throw new UsageError(`${name} needs a value`);
      return value;
    };
    if (name === '--out') opts.out = take();
    else if (name === '--skip') opts.skip.push(take());
    else if (name === '--fail-on') opts.failOn = take();
    else if (name === '--help' || name === '-h') throw new UsageError(USAGE);
    else if (a.startsWith('-') && a !== '-') throw new UsageError(`unknown option ${a}`);
    else positional(a);
  }
  if (opts.dir === undefined || opts.dir === '') throw new UsageError('missing <dir>');
  if (opts.failOn !== undefined && !SEVERITIES.includes(opts.failOn)) {
    throw new UsageError(`--fail-on must be one of ${SEVERITIES.join(', ')}`);
  }
  return opts;
}

function runChild(node, args, { cwd, stdio, env }, state) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(node, args, { cwd, stdio, env });
    } catch (err) {
      resolve({ status: null, error: err });
      return;
    }
    state.child = child;
    child.on('error', (err) => { state.child = null; resolve({ status: null, error: err }); });
    child.on('close', (code, signal) => { state.child = null; resolve({ status: code, signal }); });
  });
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const isInside = (rel) => rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);

async function lstatOrNull(p) {
  try { return await lstat(p); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

/** Read and validate the ownership marker; returns null if absent, throws a message if unusable. */
async function readMarker(markerPath) {
  const st = await lstatOrNull(markerPath);
  if (st === null) return null;
  if (st.isSymbolicLink()) throw `ownership marker ${markerPath} is a symbolic link; refusing to use it`;
  if (!st.isFile()) throw `ownership marker ${markerPath} is not a regular file; refusing to use it`;
  let doc;
  try { doc = JSON.parse(await readFile(markerPath, 'utf8')); } catch {
    throw `ownership marker ${markerPath} is not valid JSON; refusing to replace anything it guards`;
  }
  if (!doc || doc.schema !== MARKER_SCHEMA || typeof doc.files !== 'object' || doc.files === null) {
    throw `ownership marker ${markerPath} is not an ${MARKER_SCHEMA} marker; refusing to replace anything it guards`;
  }
  return doc;
}

/**
 * Check the output folder before any write. Returns { created?: boolean,
 * existing: {name: sha256}, marker } or throws a diagnostic string.
 */
async function inspectOutput(outDir, cwd, realRoot) {
  // 1. No component of the output path below the working directory may be a
  //    link, and every existing component must be a folder.
  const cwdAbs = path.resolve(cwd);
  const parts = outDir.split(path.sep).filter(Boolean);
  let prefix = path.parse(outDir).root;
  let existingPrefix = prefix;
  let missingFrom = parts.length;
  for (let k = 0; k < parts.length; k++) {
    prefix = path.join(prefix, parts[k]);
    const exempt = cwdAbs === prefix || cwdAbs.startsWith(prefix + path.sep);
    let st;
    try { st = await lstat(prefix); } catch (err) {
      if (err.code === 'ENOENT') { missingFrom = k; break; }
      throw `cannot inspect output path ${prefix}: ${err.message}`;
    }
    if (st.isSymbolicLink() && !exempt) {
      throw `output path ${prefix} is a symbolic link; refusing to write through it (--out ${outDir})`;
    }
    if (!st.isSymbolicLink() && !st.isDirectory()) {
      throw prefix === outDir
        ? `output folder ${outDir} exists and is not a folder`
        : `output folder ${outDir} cannot be created: ${prefix} exists and is not a folder`;
    }
    existingPrefix = prefix;
  }
  // 2. Physical location, compared with the audited folder.
  const realExisting = await realpath(existingPrefix);
  const realOut = path.join(realExisting, ...parts.slice(missingFrom));
  const rel = path.relative(realRoot, realOut);
  if (rel === '') throw `output folder ${outDir} is the audited folder; choose another --out`;
  const inside = isInside(rel) ? rel : null;
  // 3. Reserved destinations must be absent or owned.
  const existing = {};
  let marker = null;
  if (missingFrom === parts.length) {
    marker = await readMarker(path.join(outDir, MARKER));
    for (const name of Object.values(OUTPUT_NAMES)) {
      const p = path.join(outDir, name);
      const st = await lstatOrNull(p);
      if (st === null) continue;
      if (st.isSymbolicLink()) throw `output file ${p} is a symbolic link; refusing to replace it`;
      if (st.isDirectory()) throw `output file ${p} is a folder; refusing to replace it`;
      if (!st.isFile()) throw `output file ${p} is not a regular file; refusing to replace it`;
      const hash = sha256(await readFile(p));
      const listed = marker?.files?.[name];
      if (!Array.isArray(listed) || !listed.includes(hash)) {
        throw `output file ${p} already exists and was not written by auditkit run ` +
          `(no matching entry in ${MARKER}); move it away or choose another --out`;
      }
      existing[name] = hash;
    }
  }
  return { existing, marker, inside, outExists: missingFrom === parts.length };
}

async function writeMarker(outDir, staging, files) {
  const tmp = path.join(staging, `marker-${randomBytes(6).toString('hex')}.tmp`);
  const doc = { schema: MARKER_SCHEMA, note: 'written by auditkit run; lists sha256 of files it owns in this folder', files };
  await writeFile(tmp, JSON.stringify(doc, null, 2) + '\n', { flag: 'wx' });
  await rename(tmp, path.join(outDir, MARKER));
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
 * @param {boolean} [options.forwardSignals=false] forward SIGINT/SIGTERM to the active stage and stop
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
    inventory: path.join(outDir, OUTPUT_NAMES.inventory),
    findings: path.join(outDir, OUTPUT_NAMES.findings),
    report: path.join(outDir, OUTPUT_NAMES.report),
  };
  const stages = [];
  const fail = (error) => { log(error); return { status: 2, stages, files, error }; };

  if (typeof dir !== 'string' || dir === '') return fail('missing <dir>');
  if (options.out !== undefined && (typeof options.out !== 'string' || options.out === '')) return fail('--out needs a value');
  for (const s of skip) if (typeof s !== 'string' || s === '') return fail('--skip needs a value');
  if (failOn !== undefined && !SEVERITIES.includes(failOn)) {
    return fail(`--fail-on must be one of ${SEVERITIES.join(', ')}`);
  }
  const root = path.resolve(cwd, dir);
  let realRoot;
  try {
    if (!(await stat(root)).isDirectory()) return fail(`not a folder: ${dir}`);
    realRoot = await realpath(root);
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
  let inspected;
  try {
    inspected = await inspectOutput(outDir, cwd, realRoot);
  } catch (err) {
    return fail(typeof err === 'string' ? err : `cannot inspect output folder ${outDir}: ${err.message}`);
  }

  // Signal forwarding: remember the first signal, pass it to the running
  // stage, run nothing further and publish nothing.
  const state = { child: null, interrupted: null };
  const onSignal = (sig) => {
    const again = state.interrupted !== null;
    if (!again) state.interrupted = sig;
    if (state.child && state.child.exitCode === null && state.child.signalCode === null) {
      try { state.child.kill(again ? 'SIGKILL' : sig); } catch { /* already gone */ }
    }
  };
  const handlers = options.forwardSignals
    ? [['SIGINT', () => onSignal('SIGINT')], ['SIGTERM', () => onSignal('SIGTERM')]]
    : [];
  for (const [s, h] of handlers) process.on(s, h);

  let createdOut = false;
  let staging;
  try {
    if (!inspected.outExists) {
      try {
        await mkdir(outDir, { recursive: true });
        createdOut = true;
      } catch (err) {
        return fail(`cannot create output folder ${outDir}: ${err.message}`);
      }
    }
    try {
      staging = await mkdtemp(path.join(outDir, STAGING_PREFIX));
    } catch (err) {
      return fail(`cannot create staging folder in ${outDir}: ${err.message}`);
    }
    const staged = {
      inventory: path.join(staging, OUTPUT_NAMES.inventory),
      findings: path.join(staging, OUTPUT_NAMES.findings),
      report: path.join(staging, OUTPUT_NAMES.report),
    };
    const skipArgs = skip.flatMap((s) => ['--skip', s]);
    if (inspected.inside !== null) {
      // Exact relative path of the output folder (and so the staging folder).
      skipArgs.push('--skip', `./${inspected.inside.split(path.sep).join('/')}`);
    }
    const plan = [
      ['inventory', [scripts.inventory, root, '--out', staged.inventory, ...skipArgs]],
      ['scan', [scripts.scan, root, '--out', staged.findings, ...skipArgs,
        ...(failOn !== undefined ? ['--fail-on', failOn] : [])]],
      ['report', [scripts.report, '--inventory', staged.inventory, '--findings', staged.findings,
        '--out', staged.report]],
    ];

    let scanStatus = 0;
    for (const [name, args] of plan) {
      if (state.interrupted) return fail(`stopped by ${state.interrupted} before ${name}; nothing published`);
      const r = await runChild(node, args, { cwd, stdio, env }, state);
      stages.push({ name, status: r.status });
      if (state.interrupted) return fail(`stopped by ${state.interrupted} during ${name}; nothing published`);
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
      const produced = staged[name === 'scan' ? 'findings' : name];
      try {
        const st = await lstat(produced);
        if (!st.isFile()) throw new Error('not a file');
      } catch { return fail(`${name} did not write ${produced}; stopping`); }
    }
    if (state.interrupted) return fail(`stopped by ${state.interrupted}; nothing published`);

    // Publish. Re-check ownership right before replacing anything.
    let now;
    try {
      now = await inspectOutput(outDir, cwd, realRoot);
    } catch (err) {
      return fail(typeof err === 'string' ? `${err} (changed during the run; nothing published)` : err.message);
    }
    const fresh = {};
    for (const [key, name] of Object.entries(OUTPUT_NAMES)) fresh[name] = sha256(await readFile(staged[key]));
    try {
      const union = {};
      for (const name of Object.values(OUTPUT_NAMES)) {
        union[name] = [...new Set([now.existing[name], fresh[name]].filter(Boolean))];
      }
      await writeMarker(outDir, staging, union);
      for (const [key, name] of Object.entries(OUTPUT_NAMES)) await rename(staged[key], path.join(outDir, name));
      const final = {};
      for (const name of Object.values(OUTPUT_NAMES)) final[name] = [fresh[name]];
      await writeMarker(outDir, staging, final);
    } catch (err) {
      return fail(`cannot publish outputs into ${outDir}: ${err.message}`);
    }
    return { status: scanStatus, stages, files };
  } finally {
    for (const [s, h] of handlers) process.off(s, h);
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {});
    if (createdOut) await rmdir(outDir).catch(() => {}); // only succeeds while still empty
  }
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
  const result = await run(opts.dir, { out: opts.out, skip: opts.skip, failOn: opts.failOn, forwardSignals: true });
  return result.status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => { process.stderr.write(`auditkit run: ${err?.stack ?? err}\n`); process.exitCode = 2; },
  );
}
