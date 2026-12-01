// Stand-in stage shared by the fake inventory/scan/report scripts.
// Records its argv to $AUDITKIT_RUN_LOG (one JSON line per call), writes a
// marker to --out (unless $AUDITKIT_RUN_<NAME>_NOWRITE is set), and exits with $AUDITKIT_RUN_<NAME>_STATUS (default 0).
import { appendFileSync, writeFileSync } from 'node:fs';

export function stage(name) {
  const args = process.argv.slice(2);
  if (process.env.AUDITKIT_RUN_LOG) {
    appendFileSync(process.env.AUDITKIT_RUN_LOG, JSON.stringify({ name, args }) + '\n');
  }
  const i = args.indexOf('--out');
  const noWrite = process.env[`AUDITKIT_RUN_${name.toUpperCase()}_NOWRITE`];
  if (i >= 0 && !noWrite) writeFileSync(args[i + 1], JSON.stringify({ stage: name }) + '\n');
  const status = Number(process.env[`AUDITKIT_RUN_${name.toUpperCase()}_STATUS`] ?? 0);
  process.exit(status);
}
