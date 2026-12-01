import { readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const defaultRules = fileURLToPath(new URL('../rules/', import.meta.url));
const severities = ['high', 'medium', 'low', 'info'];
const extensions = new Map([
  ['.sol', 'solidity'],
  ['.js', 'javascript'], ['.mjs', 'javascript'], ['.cjs', 'javascript'], ['.jsx', 'javascript'],
  ['.ts', 'typescript'], ['.tsx', 'typescript'], ['.mts', 'typescript'], ['.cts', 'typescript'],
]);
const languages = new Set([...extensions.values(), 'other']);

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function loadRules(folder) {
  const entries = await readdir(folder, { withFileTypes: true });
  const rules = [];
  const ids = new Set();
  for (const entry of entries.sort((a, b) => compare(a.name, b.name))) {
    if (entry.isSymbolicLink()) {
      if (entry.name.endsWith('.mjs') || entry.name.endsWith('.MJS')) {
        throw new Error(`Rule pack ${entry.name}: symbolic links are not supported`);
      }
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name.endsWith('.MJS')) throw new Error(`Rule pack ${entry.name}: uppercase .MJS extension is not supported`);
    if (!entry.name.endsWith('.mjs') || entry.name.endsWith('.test.mjs')) continue;
    const pack = entry.name.slice(0, -4);
    try {
      const { default: contents } = await import(pathToFileURL(resolve(folder, entry.name)).href);
      if (!Array.isArray(contents)) throw new Error('default export must be an array');
      for (const [index, rule] of contents.entries()) {
        if (!rule || typeof rule !== 'object'
          || typeof rule.id !== 'string'
          || !rule.id.startsWith(pack + '/')
          || !/^[^/\s]+$/u.test(rule.id.slice(pack.length + 1))
          || ids.has(rule.id)
          || typeof rule.title !== 'string' || !rule.title.trim()
          || !severities.includes(rule.severity)
          || !Array.isArray(rule.languages) || !rule.languages.length
          || !(rule.languages.length === 1 && rule.languages[0] === '*')
            && !Array.from(rule.languages).every(language => languages.has(language))
          || !(rule.pattern instanceof RegExp) || rule.pattern.global || rule.pattern.sticky
          || typeof rule.advice !== 'string' || !rule.advice.trim()) {
          throw new Error(`malformed rule at index ${index}`);
        }
        ids.add(rule.id);
        rules.push(rule);
      }
    } catch (error) {
      throw new Error(`Rule pack ${entry.name}: ${error.message ?? error}`);
    }
  }
  if (rules.length === 0) throw new Error('Rule packs: no production rules found');
  return rules;
}

async function* walk(root, skippedNames, skippedPaths, prefix = '') {
  for (const entry of await readdir(resolve(root, prefix), { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory() && !skippedNames.has(entry.name) && !skippedPaths.has(path)) {
      yield* walk(root, skippedNames, skippedPaths, path + '/');
    } else if (entry.isFile()) {
      yield path;
    }
  }
}

function comments(line) {
  const found = [];
  let quote = '';
  for (let i = 0; i < line.length;) {
    const char = line[i];
    if (quote) {
      if (char === '\\') i += 2;
      else { if (char === quote) quote = ''; i++; }
      continue;
    }
    if (char === '"' || char === "'" || char === '`') { quote = char; i++; continue; }
    if (line.startsWith('//', i) || char === '#') {
      found.push({ start: i, end: line.length, text: line.slice(i + (char === '#' ? 1 : 2)) });
      break;
    }
    if (line.startsWith('/*', i)) {
      const end = line.indexOf('*/', i + 2);
      const stop = end < 0 ? line.length : end + 2;
      found.push({ start: i, end: stop, text: line.slice(i + 2, end < 0 ? line.length : end) });
      i = stop;
      continue;
    }
    if (line.startsWith('<!--', i)) {
      const end = line.indexOf('-->', i + 4);
      const stop = end < 0 ? line.length : end + 3;
      found.push({ start: i, end: stop, text: line.slice(i + 4, end < 0 ? line.length : end) });
      i = stop;
      continue;
    }
    i++;
  }
  return found;
}

function hasIgnore(line, ruleId, mode) {
  for (const comment of comments(line)) {
    const directive = /^\s*auditkit-ignore\s+([^\s*]+)(?:\s+.*)?\s*$/u.exec(comment.text);
    if (!directive || directive[1] !== ruleId) continue;
    const before = line.slice(0, comment.start).trim();
    const after = line.slice(comment.end).trim();
    if ((mode === 'inline' && before !== '')
      || (mode === 'standalone' && before === '' && after === '')) return true;
  }
  return false;
}

async function canonicalPath(path) {
  const absolute = resolve(path);
  let ancestor = absolute;
  const suffix = [];
  while (true) {
    try {
      const resolvedAncestor = await realpath(ancestor);
      return resolve(resolvedAncestor, ...suffix.reverse());
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      const parent = resolve(ancestor, '..');
      if (parent === ancestor) throw error;
      suffix.push(ancestor.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
      ancestor = parent;
    }
  }
}

/**
 * Scan a directory and return its findings document.
 * Options: rules is the rule-pack directory; skip accepts directory names or
 * root-relative subtree paths. Ignore comments support slash-line, block,
 * hash-line and HTML comment forms.
 * CLI output and exit status are handled by the entry point.
 */
export async function scan(dir, { rules = defaultRules, skip = [], exclude = [] } = {}) {
  const root = resolve(dir);
  const packs = await loadRules(resolve(rules));
  const skippedNames = new Set(['.git', 'node_modules', 'auditkit']);
  const skippedPaths = new Set();
  for (const item of skip) {
    const normalized = item.replaceAll('\\', '/').split('/').filter(part => part !== '.' && part !== '').join('/');
    if (!normalized || normalized === '.') continue;
    if (!normalized.includes('/')) skippedNames.add(normalized);
    else skippedPaths.add(normalized);
  }
  const excluded = new Set(await Promise.all(exclude.map(canonicalPath)));
  const findings = [];
  const summary = { high: 0, medium: 0, low: 0, info: 0 };
  const decoder = new TextDecoder('utf-8', { fatal: true });

  for await (const path of walk(root, skippedNames, skippedPaths)) {
    if (excluded.has(await canonicalPath(resolve(root, path)))) continue;
    const language = extensions.get(extname(path).toLowerCase()) ?? 'other';
    const applicable = packs.filter(rule => rule.languages.includes('*') || rule.languages.includes(language));
    const bytes = await readFile(resolve(root, path));
    if (!applicable.length || bytes.includes(0)) continue;

    let content;
    try {
      content = decoder.decode(bytes);
    } catch {
      continue;
    }

    const lines = content.split(/\r\n|\n|\r/u);
    if (lines.at(-1) === '') lines.pop();
    for (const [index, line] of lines.entries()) {
      for (const rule of applicable) {
        if (rule.pattern.test(line) && !hasIgnore(line, rule.id, 'inline')
          && !hasIgnore(lines[index - 1] ?? '', rule.id, 'standalone')) {
          findings.push({
            rule: rule.id, severity: rule.severity, title: rule.title, path,
            line: index + 1, excerpt: line.trim().slice(0, 200), advice: rule.advice,
          });
          summary[rule.severity]++;
        }
      }
    }
  }

  findings.sort((a, b) => compare(a.path, b.path) || a.line - b.line || compare(a.rule, b.rule));
  return { schema: 'auditkit-findings@1', root, findings, summary };
}

async function main(args) {
  const [dir, ...flags] = args;
  if (!dir || dir.startsWith('--')) throw new Error('expected an audited directory');
  const options = { skip: [] };
  const single = new Set();
  for (let i = 0; i < flags.length; i += 2) {
    const [flag, value] = [flags[i], flags[i + 1]];
    if (!['--out', '--rules', '--skip', '--fail-on'].includes(flag)) {
      throw new Error(`unknown argument: ${flag}`);
    }
    if (!value || value.startsWith('--')) throw new Error(`expected a value for ${flag}`);
    if (flag === '--skip') {
      options.skip.push(value);
    } else {
      if (single.has(flag)) throw new Error(`duplicate option: ${flag}`);
      single.add(flag);
      options[flag.slice(2)] = value;
    }
  }

  const threshold = options['fail-on'];
  if (threshold !== undefined && !severities.includes(threshold)) {
    throw new Error(`invalid severity: ${threshold}`);
  }
  if (options.out) options.exclude = [options.out];
  const document = await scan(dir, options);
  const output = JSON.stringify(document, null, 2) + '\n';
  if (options.out) await writeFile(options.out, output);
  else process.stdout.write(output);

  if (threshold && severities.slice(0, severities.indexOf(threshold) + 1)
    .some(severity => document.summary[severity] > 0)) return 1;
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`scan: ${error.message}`);
    process.exitCode = 2;
  }
}
