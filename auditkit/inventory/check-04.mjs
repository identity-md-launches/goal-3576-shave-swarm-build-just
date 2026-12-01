import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const scratch = path.join(repo, 'test', 'scratch');
mkdirSync(scratch, { recursive: true });
const tmp = mkdtempSync(path.join(scratch, 'inventory-04-'));
try {
  const run = spawnSync(process.execPath, [
    '--test', '--test-reporter=tap',
    path.join(here, 'inventory.test.mjs'), path.join(here, 'regression-04.test.mjs'),
  ], {
    cwd: repo,
    env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp },
    stdio: 'inherit',
    timeout: 90000,
  });
  if (run.error) console.error(run.error.message);
  if (run.signal) console.error(`Inventory tests terminated by ${run.signal}`);
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
