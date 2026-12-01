// Controlled long-running stage for signal tests. Writes $AUDITKIT_RUN_READY
// once its handlers are installed, then waits. On SIGINT/SIGTERM it appends the
// signal name to $AUDITKIT_RUN_GOT_SIGNAL and exits after a short delay.
// Exits on its own after 20 s so a broken test cannot leave it running.
import { appendFileSync, writeFileSync } from 'node:fs';

const onSignal = (sig) => {
  if (process.env.AUDITKIT_RUN_GOT_SIGNAL) appendFileSync(process.env.AUDITKIT_RUN_GOT_SIGNAL, `${sig}\n`);
  setTimeout(() => process.exit(0), 100);
};
process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);
const keep = setInterval(() => {}, 1000);
setTimeout(() => { clearInterval(keep); process.exit(3); }, 20000);
if (process.env.AUDITKIT_RUN_READY) writeFileSync(process.env.AUDITKIT_RUN_READY, String(process.pid));
