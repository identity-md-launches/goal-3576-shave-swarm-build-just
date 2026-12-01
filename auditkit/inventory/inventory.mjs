#!/usr/bin/env node
// auditkit inventory stage.
//
//   node auditkit/inventory/inventory.mjs <dir> [--out file] [--skip name]
//
// Walks <dir> and writes the inventory JSON ("auditkit-inventory@1") to
// standard output, or to --out when given. Node.js 20 or later, standard
// library only.
//
// Exit status: 0 on success, 2 for wrong usage or unreadable input.

import { isUtf8 } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA = 'auditkit-inventory@1';

/** Files larger than this many bytes are role "other" with lines 0. */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;

/** Folder names every walk skips, before any --skip name. */
export const DEFAULT_SKIP = Object.freeze(['.git', 'node_modules', 'auditkit']);

/** Language names, in the order totals.byLanguage lists them. */
export const LANGUAGES = Object.freeze(['solidity', 'javascript', 'typescript', 'other']);

export const USAGE = 'usage: node auditkit/inventory/inventory.mjs <dir> [--out file] [--skip name]';

const LANGUAGE_BY_EXTENSION = new Map([
  ['.sol', 'solidity'],
  ['.js', 'javascript'],
  ['.mjs', 'javascript'],
  ['.cjs', 'javascript'],
  ['.jsx', 'javascript'],
  ['.ts', 'typescript'],
  ['.tsx', 'typescript'],
  ['.mts', 'typescript'],
  ['.cts', 'typescript'],
]);

const TEST_FOLDERS = new Set(['test', 'tests', '__tests__']);

const DOC_EXTENSIONS = new Set(['.md', '.rst', '.txt']);

// Manifests, lockfiles and settings files known by their exact name.
const CONFIG_NAMES = new Set([
  // manifests
  'package.json', 'bower.json', 'deno.json', 'deno.jsonc', 'jsr.json', 'lerna.json', 'nx.json',
  'turbo.json', 'foundry.toml', 'remappings.txt', 'soldeer.toml', 'brownie-config.yaml',
  'brownie-config.yml', 'truffle-config.js', 'truffle.js', 'Cargo.toml', 'pyproject.toml',
  'requirements.txt', 'setup.cfg', 'Pipfile', 'go.mod', 'go.work', 'composer.json', 'Gemfile',
  'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts',
  'pnpm-workspace.yaml',
  // lockfiles
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock',
  'bun.lockb', 'deno.lock', 'foundry.lock', 'soldeer.lock', 'Cargo.lock', 'poetry.lock',
  'uv.lock', 'Pipfile.lock', 'go.sum', 'go.work.sum', 'composer.lock', 'Gemfile.lock',
  // settings
  'jsconfig.json', 'slither.config.json', 'echidna.yaml', 'echidna.config.yaml', 'medusa.json',
  'mythril.config.json', 'codecov.yml', 'renovate.json', 'tox.ini', 'Dockerfile', 'Makefile',
  '.editorconfig', '.gitignore', '.gitattributes', '.gitmodules', '.npmrc', '.npmignore',
  '.nvmrc', '.node-version', '.yarnrc', '.yarnrc.yml', '.dockerignore', '.prettierignore',
  '.eslintignore', '.solhintignore', '.solcover.js', '.solhint.json', '.env', '.envrc',
  '.tool-versions', '.browserslistrc',
]);

// Settings formats: a file with one of these extensions is a settings file.
const CONFIG_EXTENSIONS = new Set([
  '.toml', '.yaml', '.yml', '.ini', '.cfg', '.conf', '.properties', '.lock',
]);

const CONFIG_PATTERNS = [
  /^\.env\../, // .env.example, .env.local
  /^\.[^.]+rc(\.(json|js|cjs|mjs|ts|yaml|yml|toml))?$/, // .eslintrc.json, .prettierrc, .babelrc
  /\.config\.(json|js|cjs|mjs|ts|cts|mts)$/, // hardhat.config.ts, eslint.config.js
  /^tsconfig(\..+)?\.json$/, // tsconfig.json, tsconfig.build.json
];

/** An error whose exitCode the command reports; 2 covers usage and unreadable input. */
export class InventoryError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'InventoryError';
    this.exitCode = 2;
  }
}

/** Language of a path, by its extension alone. */
export function languageOf(filePath) {
  const ext = path.extname(String(filePath)).toLowerCase();
  return LANGUAGE_BY_EXTENSION.get(ext) ?? 'other';
}

function isConfigName(name) {
  if (CONFIG_NAMES.has(name)) return true;
  if (CONFIG_EXTENSIONS.has(path.posix.extname(name).toLowerCase())) return true;
  return CONFIG_PATTERNS.some((pattern) => pattern.test(name));
}

/**
 * Role of a path relative to the audited folder (forward slashes), by name
 * alone: test, config, doc, source or other, the first that applies in that
 * order. A file over 2 MB or holding a NUL byte is "other" whatever this says.
 */
export function roleOf(relPath) {
  const segments = String(relPath).split(path.sep === '/' ? '/' : /[\\/]/);
  const name = segments.pop();
  if (segments.some((segment) => TEST_FOLDERS.has(segment))) return 'test';
  if (name.toLowerCase().endsWith('.t.sol') || name.includes('.test.') || name.includes('.spec.')) return 'test';
  if (isConfigName(name)) return 'config';
  if (DOC_EXTENSIONS.has(path.posix.extname(name).toLowerCase())) return 'doc';
  if (languageOf(name) !== 'other') return 'source';
  return 'other';
}

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function unreadable(what, target, error) {
  const reason = error && error.code ? error.code : String(error && error.message);
  return new InventoryError(`cannot read ${what} ${target}: ${reason}`, { cause: error });
}

/** Count LF, CRLF and CR terminators, plus an unterminated last line. */
function countLines(buffer) {
  let lines = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i];
    if (byte === 10 || (byte === 13 && buffer[i + 1] !== 10)) lines += 1;
  }
  const last = buffer[buffer.length - 1];
  if (last !== undefined && last !== 10 && last !== 13) lines += 1;
  return lines;
}

/** Hash a file of any size in fixed memory. Returns { bytes, sha256 }. */
function hashLargeFile(absPath) {
  const hash = createHash('sha256');
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  let bytes = 0;
  const fd = openSync(absPath, 'r');
  try {
    for (;;) {
      const read = readSync(fd, chunk, 0, chunk.length, null);
      if (read === 0) break;
      hash.update(chunk.subarray(0, read));
      bytes += read;
    }
  } finally {
    closeSync(fd);
  }
  return { bytes, sha256: hash.digest('hex') };
}

function describeFile(absPath, relPath, stats) {
  const language = languageOf(relPath);
  try {
    if (stats.size > MAX_TEXT_BYTES) {
      const { bytes, sha256 } = hashLargeFile(absPath);
      return { path: relPath, language, role: 'other', lines: 0, bytes, sha256 };
    }
    const content = readFileSync(absPath);
    const sha256 = createHash('sha256').update(content).digest('hex');
    const opaque = content.length > MAX_TEXT_BYTES || content.includes(0);
    return {
      path: relPath,
      language,
      role: opaque ? 'other' : roleOf(relPath),
      lines: opaque ? 0 : countLines(content),
      bytes: content.length,
      sha256,
    };
  } catch (error) {
    throw unreadable('file', absPath, error);
  }
}

function normaliseSkip(skip) {
  const given = skip === undefined || skip === null ? [] : Array.isArray(skip) ? skip : [skip];
  const names = new Set(DEFAULT_SKIP);
  const paths = new Set();
  for (const entry of given) {
    if (typeof entry !== 'string' || entry === '') {
      throw new InventoryError('--skip needs a folder name');
    }
    // "out" and "out/" name a folder anywhere in the walk; a value holding a
    // slash inside it ("./out", "packages/p/out") is one folder, by its path
    // relative to the audited folder.
    const trimmed = entry.replaceAll('\\', '/').replace(/\/+$/, '');
    if (trimmed === '' || trimmed === '.') continue;
    if (trimmed.includes('/')) paths.add(trimmed.replace(/^(\.\/)+/, ''));
    else names.add(trimmed);
  }
  return { names, paths };
}

function walk(rootAbs, skip, excludeAbs) {
  const files = [];
  const pending = [''];
  while (pending.length > 0) {
    const relDir = pending.pop();
    const absDir = relDir === '' ? rootAbs : path.join(rootAbs, relDir);
    let entries;
    try {
      entries = readdirSync(absDir, { encoding: 'buffer' });
    } catch (error) {
      throw unreadable('folder', absDir, error);
    }
    for (const entry of entries) {
      const name = decodePath(entry, absDir);
      const relPath = relDir === '' ? name : `${relDir}/${name}`;
      const absPath = path.join(absDir, name);
      let stats;
      try {
        stats = lstatSync(absPath);
      } catch (error) {
        throw unreadable('entry', absPath, error);
      }
      if (stats.isDirectory()) {
        if (skip.names.has(name) || skip.paths.has(relPath)) continue;
        pending.push(relPath);
      } else if (stats.isFile() && absPath !== excludeAbs) {
        files.push(describeFile(absPath, relPath, stats));
      }
      // Links, sockets, pipes and devices are not files of the project.
    }
  }
  files.sort((a, b) => compareCodeUnits(a.path, b.path));
  return files;
}

function decodePath(bytes, location) {
  if (!isUtf8(bytes)) {
    throw new InventoryError(`unsupported filename encoding at ${location} (bytes: ${bytes.toString('hex')})`);
  }
  return bytes.toString('utf8');
}

function realPath(dir) {
  return decodePath(realpathSync.native(dir, { encoding: 'buffer' }), dir);
}

/** Resolve the existing ancestor of a directory without creating it. */
function canonicalDirectory(dir) {
  try {
    return realPath(dir);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = path.dirname(dir);
    if (parent === dir) throw error;
    return path.join(canonicalDirectory(parent), path.basename(dir));
  }
}

/**
 * The Git commit checked out in the folder, or null where the folder is not
 * part of a Git checkout, the checkout has no commit, or Git is absent.
 */
export function gitRevision(dir) {
  const env = { ...process.env };
  // Variables that point Git at another repository (set inside Git hooks).
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR']) {
    delete env[name];
  }
  let result;
  try {
    // HEAD^{commit} is the commit; HEAD:./ resolves only when that commit
    // holds this folder, so an untracked folder nested in someone else's
    // checkout does not borrow its revision.
    result = spawnSync('git', ['rev-parse', '--quiet', 'HEAD^{commit}', 'HEAD:./'], {
      cwd: dir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 15000,
      windowsHide: true,
    });
  } catch {
    return null;
  }
  if (result.error || result.status !== 0 || typeof result.stdout !== 'string') return null;
  const [commit, tree] = result.stdout.split(/\r?\n/);
  const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
  return objectId.test(commit ?? '') && objectId.test(tree ?? '') ? commit : null;
}

/**
 * Build the inventory of a folder.
 *
 * @param {string} dir folder to audit
 * @param {{ skip?: string | string[], out?: string }} [options]
 *   skip: further folder names the walk skips; out: also write the JSON there.
 * @returns the inventory object (schema "auditkit-inventory@1")
 * @throws {InventoryError} exitCode 2, for a missing or unreadable folder or file
 */
export function inventory(dir, options = {}) {
  if (dir !== null && typeof dir === 'object' && !Array.isArray(dir)) {
    options = dir;
    dir = options.dir;
  }
  if (typeof dir !== 'string' || dir === '') {
    throw new InventoryError('inventory needs a folder to audit');
  }
  options = options ?? {};
  const rootAbs = path.resolve(dir);
  let physicalRoot;
  let stats;
  try {
    stats = statSync(rootAbs);
    if (stats.isDirectory()) physicalRoot = realPath(rootAbs);
  } catch (error) {
    if (error instanceof InventoryError) throw error;
    throw unreadable('folder', rootAbs, error);
  }
  if (!stats.isDirectory()) {
    throw new InventoryError(`cannot read folder ${rootAbs}: not a folder`);
  }
  const skip = normaliseSkip(options.skip);
  const out = typeof options.out === 'string' && options.out !== '' ? path.resolve(options.out) : null;

  const destination = out === null ? null : outputPath(out);
  const files = walk(physicalRoot, skip, destination);

  const byLanguage = {};
  for (const language of LANGUAGES) byLanguage[language] = { files: 0, lines: 0 };
  let lines = 0;
  for (const file of files) {
    byLanguage[file.language].files += 1;
    byLanguage[file.language].lines += file.lines;
    lines += file.lines;
  }

  const result = {
    schema: SCHEMA,
    root: rootAbs.split(path.sep).join('/'),
    revision: gitRevision(rootAbs),
    provenance: { kind: 'working-tree', verified: false },
    files,
    totals: { files: files.length, lines, byLanguage },
  };
  if (destination !== null) writeInventory(destination, result);
  return result;
}

export default inventory;

/** The exact text the command writes for an inventory. */
export function serialise(result) {
  return `${JSON.stringify(result, null, 2)}\n`;
}

function writeError(outPath, error) {
  const reason = error && error.code ? error.code : String(error && error.message);
  return new InventoryError(`cannot write ${outPath}: ${reason}`, { cause: error });
}

function outputPath(outPath) {
  try {
    const destination = path.join(canonicalDirectory(path.dirname(outPath)), path.basename(outPath));
    const stats = lstatSync(destination, { throwIfNoEntry: false });
    if (stats?.isSymbolicLink()) throw new Error('output is a symbolic link');
    if (stats && !stats.isFile()) throw new Error('output is not a regular file');
    return destination;
  } catch (error) {
    throw writeError(outPath, error);
  }
}

function writeInventory(outPath, result) {
  let tempDir;
  try {
    const parent = path.dirname(outPath);
    mkdirSync(parent, { recursive: true });
    tempDir = mkdtempSync(path.join(parent, '.inventory-'));
    const tempFile = path.join(tempDir, 'output');
    writeFileSync(tempFile, serialise(result), { flag: 'wx', mode: 0o600 });
    // Rename replaces the directory entry without writing through a link.
    renameSync(tempFile, outPath);
  } catch (error) {
    throw writeError(outPath, error);
  } finally {
    if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true });
  }
}

/** Parse command-line arguments into { dir, out, skip, help }. */
export function parseArgs(argv) {
  const parsed = { dir: null, out: null, skip: [], help: false };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (arg === '--') {
      positional.push(...argv.slice(i + 1).map(String));
      break;
    }
    if (arg === '--help' || arg === '-h') {
      parsed.help = true;
      continue;
    }
    const match = /^--(out|skip)(?:=(.*))?$/s.exec(arg);
    if (match) {
      let value = match[2];
      if (value === undefined) {
        i += 1;
        if (i >= argv.length) throw new InventoryError(`--${match[1]} needs a value`);
        value = String(argv[i]);
      }
      if (value === '' || (match[2] === undefined && value.startsWith('-') && value !== '-')) {
        throw new InventoryError(`--${match[1]} needs a value`);
      }
      if (match[1] === 'skip') parsed.skip.push(value);
      else if (parsed.out !== null) throw new InventoryError('--out given more than once');
      else parsed.out = value;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') throw new InventoryError(`unknown option ${arg}`);
    positional.push(arg);
  }
  if (parsed.help) return parsed;
  if (positional.length === 0) throw new InventoryError('missing <dir>');
  if (positional.length > 1) throw new InventoryError(`unexpected argument ${positional[1]}`);
  parsed.dir = positional[0];
  return parsed;
}

/**
 * Run the command. Returns its exit status: 0, or 2 for wrong usage or
 * unreadable input. Never calls process.exit.
 */
export function main(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    stderr.write(`inventory: ${error.message}\n${USAGE}\n`);
    return 2;
  }
  if (parsed.help) {
    stdout.write(`${USAGE}\n`);
    return 0;
  }
  try {
    const result = inventory(parsed.dir, { skip: parsed.skip, out: parsed.out ?? undefined });
    if (parsed.out === null) stdout.write(serialise(result));
    return 0;
  } catch (error) {
    stderr.write(`inventory: ${error && error.message ? error.message : error}\n`);
    return 2;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  // exitCode, not exit(): lets a large JSON flush through a pipe.
  process.exitCode = main();
}
