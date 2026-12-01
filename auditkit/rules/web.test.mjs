import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import rules from './web.mjs';

const ids = [
  'eval',
  'new-function',
  'dynamic-shell-command',
  'inner-html',
  'dangerously-set-inner-html',
  'math-random-identifier',
  'tls-reject-unauthorized',
  'tls-env-disabled',
  'plain-http',
  'wildcard-post-message',
  'wildcard-cors',
  'max-uint-approval',
  'outer-html',
  'insert-adjacent-html',
].map((name) => `web/${name}`);
const samples = readFileSync(new URL('./fixtures/web/rule-cases.txt', import.meta.url), 'utf8')
  .trimEnd()
  .split(/\r?\n/);

function matches(line) {
  return rules.filter(({ pattern }) => pattern.test(line)).map(({ id }) => id);
}

test('web rules conform to the rule pack contract', () => {
  assert.deepEqual(rules.map(({ id }) => id).sort(), [...ids].sort());
  assert.equal(samples.length, ids.length * 2);
  for (const rule of rules) {
    assert.deepEqual(Object.keys(rule).sort(), ['advice', 'id', 'languages', 'pattern', 'severity', 'title']);
    assert.deepEqual(rule.languages, ['javascript', 'typescript']);
    assert.match(rule.severity, /^(high|medium|low|info)$/);
    assert.ok(rule.pattern instanceof RegExp);
    assert.doesNotMatch(rule.pattern.flags, /[gy]/);
    for (const field of ['title', 'advice']) {
      assert.equal(typeof rule[field], 'string');
      assert.ok(rule[field].trim());
    }
  }
});

for (const [index, id] of ids.entries()) {
  test(id, () => {
    const [positive, nearMiss] = samples.slice(index * 2, index * 2 + 2);
    assert.deepEqual(matches(positive), [id]);
    assert.deepEqual(matches(nearMiss), []);
  });
}

test('alternate syntax and near misses', () => {
  const cases = readFileSync(new URL('./fixtures/web/syntax-cases.txt', import.meta.url), 'utf8')
    .trimEnd()
    .split(/\r?\n/);

  for (const [index, sample] of cases.entries()) {
    const [name, line] = sample.split('\t');
    assert.deepEqual(matches(line), name === '-' ? [] : [`web/${name}`], `syntax-cases.txt:${index + 1}`);
  }
});

test('shell exec only recognizes unqualified calls and supported receivers', () => {
  for (const receiver of ['', 'child_process.', 'cp . ']) {
    for (const method of ['exec', 'execSync']) {
      const line = `${receiver}${method}(prefix+s)`;
      assert.deepEqual(matches(line), ['web/dynamic-shell-command'], line);
    }
  }

  for (const receiver of ['re.', 're . ', 're?.', 'obj.cp.', 'mycp.', 'obj.child_process . ']) {
    const line = `${receiver}exec(prefix+s)`;
    assert.deepEqual(matches(line), [], line);
  }
});

test('postMessage checks the origin after at most two payload delimiter levels', () => {
  for (const payload of ['{a:{b:1}}', 'f(g(x))', '[{a:"},*"}]', 'f(["),"])']) {
    for (const origin of ["'*'", "{ targetOrigin: '*' }"]) {
      const line = `w.postMessage(${payload}, ${origin})`;
      assert.deepEqual(matches(line), ['web/wildcard-post-message'], line);
    }
    for (const origin of ["'https://example.test'", "{ targetOrigin: 'https://example.test' }"]) {
      const line = `w.postMessage(${payload}, ${origin})`;
      assert.deepEqual(matches(line), [], line);
    }
  }
  assert.deepEqual(matches("w.postMessage(f(g(h(x))), '*')"), []);
  assert.deepEqual(matches("w.postMessage({a:{b:[1]}}, '*')"), []);
});

test('CORS checks top-level origin after at most two nested delimiter levels', () => {
  for (const methods of ['{a:1}', '{a:[1]}', 'f(g(x))', '"},origin:*"']) {
    const prefix = `cors({methods:${methods},`;
    const wildcard = `${prefix}origin:'*'})`;
    const restrictive = `${prefix}origin:'https://example.test'})`;
    assert.deepEqual(matches(wildcard), ['web/wildcard-cors'], wildcard);
    assert.deepEqual(matches(restrictive), [], restrictive);
  }
  assert.deepEqual(matches("cors({methods:{a:1}, credentials:true, origin:'*'})"), ['web/wildcard-cors']);
  assert.deepEqual(matches("cors({methods:{origin:'*'},origin:'https://example.test'})"), []);
  assert.deepEqual(matches("cors({methods:{a:{b:[1]}},origin:'*'})"), []);
});
