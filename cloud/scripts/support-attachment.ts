// Saves a stored support attachment to a folder, safely. Run by the OWNER on a machine that can reach the database:
//   npm run support:attachment -- list [<messageId>]          lists attachments (newest first) with their ids and status
//   npm run support:attachment -- get <attachmentId> [folder]  writes the file into the folder (default ./support-attachments)
// Attachments are untrusted files from strangers. They are never opened, previewed or served by Petali; this tool only writes the bytes under a sanitised name that cannot escape
// the folder, never overwrites an existing file, and tells you when the type is risky. Open files from unknown senders only in a safe environment.
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../src/config/env';
import { createPool } from '../src/db/pool';
import { sanitizeFilename } from '../src/modules/support/service';

async function main(): Promise<void> {
  const [cmd, a, b] = process.argv.slice(2); const config = loadConfig(); const pool = createPool(config);
  try {
    if (cmd === 'list') {
      const rows = (await pool.query(`SELECT a.id, a.filename, a.content_type, a.size_bytes, a.status, a.risky, m.from_address, m.subject FROM support_attachments a JOIN support_messages m ON m.id = a.message_id ${a ? 'WHERE a.message_id = $1' : ''} ORDER BY a.created_at DESC LIMIT 50`, a ? [a] : [])).rows;
      for (const r of rows) console.log(`${r.id}  ${r.status}${r.risky ? ' RISKY' : ''}  ${r.size_bytes ?? '?'} B  ${r.content_type ?? '?'}  ${r.filename}  (from ${r.from_address})`);
      if (!rows.length) console.log('No attachments.');
    } else if (cmd === 'get' && a) {
      const r = (await pool.query('SELECT filename, data, status, risky FROM support_attachments WHERE id = $1', [a])).rows[0] as { filename: string; data: Buffer | null; status: string; risky: boolean } | undefined;
      if (!r) { console.error('No such attachment.'); process.exitCode = 1; return; }
      if (r.status !== 'stored' || !r.data) { console.error(`This attachment was not stored (status: ${r.status}). Open the original message in the Resend dashboard (Emails, Receiving) if you really need it.`); process.exitCode = 1; return; }
      const dir = b ?? 'support-attachments'; mkdirSync(dir, { recursive: true });
      const safe = sanitizeFilename(r.filename); let target = join(dir, safe); for (let i = 1; existsSync(target); i += 1) target = join(dir, `${i}_${safe}`);
      writeFileSync(target, r.data, { flag: 'wx' }); console.log(`Saved ${target}${r.risky ? '  (RISKY type: do not open it on your normal computer)' : ''}`);
    } else { console.error('Usage: support-attachment list [messageId] | get <attachmentId> [folder]'); process.exitCode = 2; }
  } finally { await pool.end(); }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
