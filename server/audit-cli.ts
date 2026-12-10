import path from 'node:path';
import { auditKeys, auditSecret, readAudit } from './audit.js';
import { loadConfig } from './config.js';

// Decrypt and check the server's audit log.
//
//   node dist/server/audit-cli.js            every entry, oldest first
//   node dist/server/audit-cli.js --check    only whether the chain is whole
//   node dist/server/audit-cli.js --json     entries as JSON lines
//
// It needs the same MARSAD_SECRET (or data/server.key) the server uses.
// Exit code 0 when the whole log checks out, 2 when it does not.

const args = new Set(process.argv.slice(2));
const config = loadConfig();
const keyFile = path.resolve(config.SERVER_KEY_FILE);
if (!config.MARSAD_SECRET && !(await import('node:fs')).existsSync(keyFile)) {
  console.error(`No MARSAD_SECRET and no ${keyFile}: there is no key to read the log with.`);
  process.exit(1);
}
const { secret } = await auditSecret(config.MARSAD_SECRET, keyFile);
const keys = auditKeys(secret);
const { files, joins } = await readAudit(path.resolve(config.AUDIT_LOG_FILE), keys, config.AUDIT_LOG_KEEP + 1);

let ok = files.length > 0;
if (!files.length) console.error('No audit log found.');
files.forEach((f, i) => {
  if (i > 0 && !joins[i - 1]) {
    ok = false;
    console.error(`! ${path.basename(f.file)} does not follow from ${path.basename(files[i - 1].file)}: a file is missing or was replaced`);
  }
  if (!args.has('--check')) {
    for (const e of f.entries) {
      if (args.has('--json')) console.log(JSON.stringify(e));
      else console.log(`${new Date(e.t).toISOString()}  ${e.k.padEnd(22)} ${e.d ?? ''}`.trimEnd());
    }
  }
  if (f.broken) {
    ok = false;
    console.error(`! ${path.basename(f.file)} line ${f.broken} does not check out: the log was changed there, or written with another key`);
  }
});
const total = files.reduce((n, f) => n + f.entries.length, 0);
console.error(ok ? `Intact: ${total} entries in ${files.length} file(s), every one following from the one before.` : `NOT intact (${total} entries read).`);
process.exit(ok ? 0 : 2);
