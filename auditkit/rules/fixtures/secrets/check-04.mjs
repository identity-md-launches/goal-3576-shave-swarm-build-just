#!/usr/bin/env node
// Check for kit-repair-04 / rules-secrets (review IDs rules-secrets-01..09).
// Run from the repository root: node auditkit/rules/fixtures/secrets/check-04.mjs
// Node.js 20+ standard library only. Every sample is a generated, inert string;
// no real credential or key appears here. Exits nonzero on any failure.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import samples from './samples.mjs';
import rules from '../../secrets.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const rulesDir = resolve(here, '../..');
const byId = Object.fromEntries(rules.map((rule) => [rule.id.slice('secrets/'.length), rule]));
const results = [];
let failures = 0;

function check(name, fn) {
  try {
    fn();
    results.push(`ok   ${name}`);
  } catch (error) {
    failures++;
    results.push(`FAIL ${name}: ${String(error?.message ?? error).split('\n').slice(0, 6).join(' | ')}`);
  }
}

const hits = (line) => rules.filter(({ pattern }) => pattern.test(line)).map(({ id }) => id.slice(8)).sort();

// Generated inert values.
const fakeHex = '0'.repeat(64);
const fakePassword = ['fake', 'fixture', 'password'].join('-');
const fakeToken = ['fake', 'fixture', 'token'].join('-');
const url = (scheme, host) => [scheme, '://', 'fake-user', ':', fakePassword, '@', host].join('');

// --- 06: credential-URL host boundary --------------------------------------------------
// Baseline c110997 auditkit/rules/secrets.mjs:55 lookahead, kept to reproduce the evidence.
const baselineUrl = /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@?#"'<>]+:[^\s/@?#"'<>]+@(?:\[[\da-f:.]+\]|[a-z0-9][a-z0-9.-]*)(?=[:/?#\s"'<>),;]|$)/i;
const urlPositives = [
  ['template literal', 'const dsn = `' + url('postgresql', 'example.invalid') + '`;'],
  ['template literal ipv6', 'fetch(`' + url('https', '[::1]') + '`)'],
  ['array element', '[' + url('https', 'example.invalid') + ']'],
  ['array element after item', 'urls = ["x", ' + url('amqp', 'example.invalid') + ']'],
  ['object brace', '{url: ' + url('redis', 'example.invalid') + '}'],
  ['brace placeholder', '{' + url('mongodb', 'example.invalid') + '}'],
  ['scheme after dot', 'x.' + url('https', 'example.invalid') + '`'],
];
const urlNearMisses = [
  ['empty password', 'https://fake-user:@example.invalid/'],
  ['empty password in template', '`https://fake-user:@example.invalid`'],
  ['empty password in brackets', '[https://fake-user:@example.invalid]'],
  ['no password', '{https://fake-user@example.invalid}'],
  ['single slash scheme', url('https', 'example.invalid').replace('://', ':/') + '`'],
  ['missing host', url('https', '') + '`'],
  ['host starts with hyphen', url('https', '-example.invalid') + ']'],
  ['host followed by underscore', url('https', 'example_invalid') + '}'],
  ['unterminated ipv6', url('https', '[::1') + '`'],
  // Scheme must start a run of scheme characters (linear-time anchor); documented limitation.
  ['scheme after digit-dot', '1.' + url('https', 'example.invalid') + '/'],
  ['scheme after underscore', '_' + url('https', 'example.invalid') + '/'],
];

check('06 baseline misses the closing delimiters (reproduces evidence)', () => {
  for (const [label, line] of urlPositives) {
    if (label === 'template literal ipv6' || label === 'scheme after dot') continue; // ")" already terminated it at baseline
    assert.doesNotMatch(line, baselineUrl, label);
  }
});
check('06 current rule matches backtick, ] and } boundaries', () => {
  for (const [label, line] of urlPositives) assert.match(line, byId['url-credentials'].pattern, label);
});
check('06 near misses (empty password, malformed URL) stay quiet', () => {
  for (const [label, line] of urlNearMisses) assert.doesNotMatch(line, byId['url-credentials'].pattern, label);
});

// --- Documented heuristic limitations: each assertion pins current behavior ------------
// "positive" = the rule fires; "nearMiss" = it stays quiet. These are not endorsements.
const limitationCases = {
  '03': {
    rule: 'hex-private-key',
    positive: [`key = 0x${fakeHex}`, `"key": "${fakeHex}"`], // may be a storage slot or hash
    nearMiss: [`slot = 0x${fakeHex}`, `bytes32 constant KEY_SLOT = 0x${fakeHex};`],
  },
  '04': {
    rule: 'hex-private-key',
    positive: [`PRIVATE_KEY=0x${fakeHex}`],
    nearMiss: [
      `PRIVATE_KEY_1=0x${fakeHex}`,
      `const privateKeyHex = "0x${fakeHex}";`,
      `const privateKey: string = "0x${fakeHex}";`,
      `new Wallet("0x${fakeHex}")`,
    ],
  },
  '05': {
    rule: 'hardcoded-password',
    positive: [
      `password = "${fakePassword}"`,
      'password = "${DB_PASSWORD}"', // interpolation placeholder: false positive
      'password: "{{ db_password }}"', // template placeholder: false positive
    ],
    nearMiss: [
      `password := "${fakePassword}"`,
      `password=${fakePassword}`,
      'password = `' + fakePassword + '`',
      `const password: string = "${fakePassword}";`,
      `var password string = "${fakePassword}"`,
    ],
  },
  '07': {
    rule: 'pem-private-key',
    positive: [['-----BEGIN ', 'OPENSSH PRIVATE KEY', '-----'].join('')],
    nearMiss: [['-----BEGIN ', 'PGP PRIVATE KEY BLOCK', '-----'].join('')],
  },
  '08': {
    rule: 'hardcoded-access-token',
    positive: [`authToken = "${fakeToken}"`, `"bearer_token": "${fakeToken}"`],
    nearMiss: [
      `token = "${fakeToken}"`,
      `githubToken = "${fakeToken}"`,
      `SLACK_BOT_TOKEN="${fakeToken}"`,
      `headers: { Authorization: "Bearer ${fakeToken}" }`,
    ],
  },
};
for (const [id, { rule, positive, nearMiss }] of Object.entries(limitationCases)) {
  check(`${id} ${rule}: documented positive/near-miss behavior`, () => {
    for (const line of positive) assert.match(line, byId[rule].pattern, line);
    for (const line of nearMiss) assert.doesNotMatch(line, byId[rule].pattern, line);
  });
}

// --- Quote boundaries for the literal-assignment rules ---------------------------------
check('quote boundaries', () => {
  const pw = byId['hardcoded-password'].pattern;
  const api = byId['hardcoded-api-key'].pattern;
  for (const line of [
    `password = "a\\"b"`, `password = 'it\\'s'`, `"password": "${fakePassword}",`,
    `'password' : '${fakePassword}'`, `password="${fakePassword}" // note`, `$password = "${fakePassword}";`,
  ]) assert.match(line, pw, line);
  for (const line of [
    'password = ""', "password = ''", `password = "${fakePassword}`, `password = "a" + b`,
    `password = "a".trim()`, `password == "${fakePassword}"`, `password => "${fakePassword}"`,
    `password = "a"[0]`, `password = "a"(x)`,
  ]) assert.doesNotMatch(line, pw, line);
  assert.match(`apiKey = 'x"y'`, api);
  assert.doesNotMatch(`apiKey = "x'`, api);
  assert.doesNotMatch(`apiKey = "line\nbreak"`, api);
});

// --- All rule pairs against the full pack ----------------------------------------------
// Intentional overlaps: a line may hit more than one rule only where listed here.
const allowedOverlaps = new Map([
  // A password-named assignment whose value is a credential URL: both apply.
  [`password = "${url('postgresql', 'example.invalid')}"`, ['hardcoded-password', 'url-credentials']],
]);
check('all rule pairs against the full pack', () => {
  const corpus = [];
  for (const [name, { matches, misses }] of Object.entries(samples)) {
    for (const line of matches) corpus.push([line, [name]]);
    for (const line of misses) corpus.push([line, []]);
  }
  for (const [, line] of urlPositives) corpus.push([line, ['url-credentials']]);
  for (const [, line] of urlNearMisses) corpus.push([line, []]);
  for (const { rule, positive, nearMiss } of Object.values(limitationCases)) {
    for (const line of positive) corpus.push([line, [rule]]);
    for (const line of nearMiss) corpus.push([line, []]);
  }
  for (const [line, expected] of allowedOverlaps) corpus.push([line, expected]);
  const mismatches = [];
  for (const [line, expected] of corpus) {
    const actual = hits(line);
    if (actual.join() !== [...expected].sort().join()) mismatches.push(`${JSON.stringify(line)} -> [${actual}] expected [${expected}]`);
  }
  assert.deepEqual(mismatches, []);
  // Pairwise: no rule fires on another rule's positive samples except the allowed overlaps.
  for (const a of rules) for (const b of rules) {
    if (a === b) continue;
    for (const line of samples[b.id.slice(8)].matches) assert.doesNotMatch(line, a.pattern, `${a.id} on ${b.id} sample`);
  }
});

// --- Bounded long-input checks ---------------------------------------------------------
// The baseline URL rule started a scheme at every \b, so 'a.a.a...' lines cost O(n^2)
// (about 20 s for 200000 chars). Scheme now starts only at the start of a scheme-character run.
check('bounded long inputs (each rule, 200000-char adversarial lines, < 1000 ms each)', () => {
  const n = 200000;
  const inputs = {
    'scheme dots': 'a.'.repeat(n / 2),
    'scheme then colons': 'x://' + 'a:'.repeat(n / 2),
    'many schemes': 'a://b:'.repeat(n / 6),
    'scheme hyphens': 'a-'.repeat(n / 2),
    'digit dots': '1.'.repeat(n / 2),
    'repeated authorities': 'a://b:c@'.repeat(n / 8),
    'open ipv6 hosts': 'a://b:c@['.repeat(n / 9),
    'url no host': 'a://u:' + 'p'.repeat(n) + '@',
    'name prefix': 'a'.repeat(n) + 'key',
    'name runs': 'private_key '.repeat(n / 12),
    'hex run': 'key=' + 'a'.repeat(n),
    'quote run': 'password = "' + '\\"'.repeat(n / 2),
    'escaped quotes': "apiKey = '" + "\\'".repeat(n / 2) + "'.x",
    'pem dashes': '-'.repeat(n),
  };
  const slow = [];
  for (const [label, line] of Object.entries(inputs)) {
    for (const { id, pattern } of rules) {
      const start = process.hrtime.bigint();
      pattern.test(line);
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      if (ms > 1000) slow.push(`${id} on ${label}: ${ms.toFixed(0)} ms`);
    }
  }
  assert.deepEqual(slow, []);
});

// --- Disposable fixture file scanned line by line, as the scanner splits lines ----------
const scratch = mkdtempSync(join(isAbsolute(tmpdir()) ? tmpdir() : resolve(tmpdir()), 'secrets-check-04-'));
try {
  check('disposable fixture file, scanner-style line split', () => {
    const file = join(scratch, 'fixture.mjs');
    const lines = [
      '// generated inert fixture',
      'const a = `' + url('https', 'example.invalid') + '`;',
      'const b = [' + url('https', 'example.invalid') + '];',
      'const c = {' + url('https', 'example.invalid') + '};',
      'const d = `https://fake-user:@example.invalid`;',
    ];
    writeFileSync(file, lines.join('\r\n') + '\n');
    const found = [];
    readFileSync(file, 'utf8').split(/\r\n|\n|\r/u).forEach((line, i) => {
      for (const id of hits(line)) found.push(`${i + 1}:${id}`);
    });
    assert.deepEqual(found, ['2:url-credentials', '3:url-credentials', '4:url-credentials']);
  });

  // --- Existing secrets tests in a child process with an absolute writable TMPDIR ------
  check('node --test auditkit/rules/secrets.test.mjs (child, TMPDIR absolute)', () => {
    const childTmp = mkdtempSync(join(scratch, 'tmp-'));
    assert.ok(isAbsolute(childTmp));
    const run = spawnSync(process.execPath, ['--test', join(rulesDir, 'secrets.test.mjs')], {
      cwd: rulesDir, env: { ...process.env, TMPDIR: childTmp }, encoding: 'utf8', timeout: 120000,
    });
    const out = `${run.stdout}${run.stderr}`;
    assert.equal(run.error, undefined, String(run.error));
    assert.equal(run.status, 0, out.split('\n').slice(-25).join('\n'));
    assert.match(out, /# pass [1-9]|ℹ pass [1-9]/);
    assert.match(out, /# fail 0|ℹ fail 0/);
  });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

for (const line of results) console.log(line);
console.log(`${results.length - failures}/${results.length} checks passed`);
process.exitCode = failures ? 1 : 0;
