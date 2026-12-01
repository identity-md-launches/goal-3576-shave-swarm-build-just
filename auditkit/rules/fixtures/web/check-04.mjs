import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const scratch = join(root, 'test', 'scratch');
const rulesUrl = new URL('../../web.mjs', import.meta.url);
const timeout = 5_000;

function run(args, tmpdir) {
  const child = spawnSync(process.execPath, args, {
    cwd: root,
    env: { ...process.env, TMPDIR: tmpdir },
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
  });
  process.stdout.write(child.stdout ?? '');
  process.stderr.write(child.stderr ?? '');
  if (child.error) throw child.error;
  assert.equal(child.signal, null, 'child terminated by a signal');
  assert.equal(child.status, 0, 'child exited unsuccessfully');
}

async function measure(size) {
  const { default: rules } = await import(rulesUrl);
  const cases = [
    ['dynamic-shell-command', 're . exec(', '+suffix)'],
    ['dynamic-shell-command', 'cp.exec(', ')'],
    ['wildcard-post-message', 'w.postMessage({a:{b:', "}}, 'https://example.test')"],
    ['wildcard-post-message', 'w.postMessage(f(g("', '")), "https://example.test")'],
    ['wildcard-cors', 'cors({methods:{a:', "},origin:'https://example.test'})"],
    ['wildcard-cors', 'cors({methods:{a:"', "},origin:'*'})"],
  ];
  for (const [id, prefix, suffix] of cases) {
    const { pattern } = rules.find((rule) => rule.id === `web/${id}`);
    const source = prefix + 'x'.repeat(size - prefix.length - suffix.length) + suffix;
    const start = performance.now();
    const matched = pattern.test(source);
    const elapsed = performance.now() - start;
    assert.equal(matched, false, `web/${id} matched a ${size}-character near miss`);
    console.log(`web/${id} ${JSON.stringify(prefix)} | ${size} characters | ${elapsed.toFixed(2)} ms`);
  }
}

if (process.argv[2] === '--measure') {
  await measure(Number(process.argv[3]));
} else {
  mkdirSync(scratch, { recursive: true });
  const tmpdir = mkdtempSync(join(scratch, 'rules-web-'));
  try {
    run(['--test', 'auditkit/rules/web.test.mjs'], tmpdir);
    for (const size of [100_000, 1_000_000]) {
      run([fileURLToPath(import.meta.url), '--measure', String(size)], tmpdir);
    }
  } finally {
    rmSync(tmpdir, { recursive: true, force: true });
  }
}
