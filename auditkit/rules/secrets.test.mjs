import assert from 'node:assert/strict';
import test from 'node:test';

import samples from './fixtures/secrets/samples.mjs';
import rules from './secrets.mjs';

test('secrets pack follows the rule contract and has fixtures for every rule', () => {
  assert.ok(rules.length >= 6);
  assert.deepEqual(
    rules.map(({ id }) => id).sort(),
    Object.keys(samples).map((name) => `secrets/${name}`).sort(),
  );

  for (const { id, title, severity, languages, pattern, advice } of rules) {
    assert.match(id, /^secrets\/[a-z][a-z0-9-]*$/);
    assert.ok(typeof title === 'string' && title.trim());
    assert.ok(['high', 'medium', 'low', 'info'].includes(severity));
    assert.deepEqual(languages, ['*']);
    assert.ok(pattern instanceof RegExp);
    assert.doesNotMatch(pattern.flags, /[gy]/);
    assert.ok(typeof advice === 'string' && advice.trim());
  }
});

for (const { id, pattern } of rules) {
  test(id, () => {
    const { matches, misses } = samples[id.slice('secrets/'.length)];
    assert.ok(matches.length > 0);
    assert.ok(misses.length > 0);

    for (const line of matches) assert.match(line, pattern);
    for (const line of misses) assert.doesNotMatch(line, pattern);
  });
}

test('secrets/url-credentials stays linear on long dotted lines', () => {
  const { pattern } = rules.find(({ id }) => id === 'secrets/url-credentials');
  const start = performance.now();
  assert.doesNotMatch('a.'.repeat(100_000), pattern);
  assert.ok(performance.now() - start < 1000);
});
