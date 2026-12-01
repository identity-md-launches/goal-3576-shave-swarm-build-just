// Runs auditkit run with substitute stage scripts, as the CLI would (signals
// forwarded). Used by lifecycle tests only.
//   node harness.mjs '<json {dir, out, scripts, failOn?, skip?}>'
import { run } from '../../run.mjs';

const cfg = JSON.parse(process.argv[2]);
const r = await run(cfg.dir, { ...cfg, forwardSignals: true });
process.exitCode = r.status;
