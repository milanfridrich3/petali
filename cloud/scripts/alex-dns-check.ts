// Read-only DNS check for Alex's sending domain:   npm run alex:dns-check -- alex.lives-in-the.cloud [return-path-host]
// (domain defaults to ALEX_EMAIL_DOMAIN). It performs DNS LOOKUPS only; it never changes DNS and never calls Resend. Run it from your own computer: a restricted
// network may not resolve names at all, in which case the result says "unknown", not "missing".
import { promises as dns } from 'node:dns';
import { evaluateAlexDns, type DnsSnapshot } from '../src/lib/alex-dns';

async function lookup<T>(fn: () => Promise<T>, empty: T, errors: string[], label: string): Promise<T> {
  try { return await fn(); } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'ERROR';
    if (code === 'ENODATA' || code === 'ENOTFOUND') return empty;   // "no such record"
    errors.push(`${label}: ${code}`); return empty;
  }
}
async function main(): Promise<void> {
  const domain = (process.argv[2] ?? process.env['ALEX_EMAIL_DOMAIN'] ?? '').trim().toLowerCase();
  if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(domain)) { console.error('Usage: npm run alex:dns-check -- <domain> [return-path-host]'); process.exit(2); }
  const rp = (process.argv[3] ?? `send.${domain}`).trim().toLowerCase();
  const errors: string[] = [];
  // Control lookup: a network that cannot resolve a public name at all (restricted sandbox, offline) must give "unknown", never "missing".
  await dns.resolve4('resend.com').catch((err: NodeJS.ErrnoException) => { errors.push(`control lookup resend.com: ${err.code ?? 'ERROR'}`); });
  const txt = async (name: string) => (await lookup(() => dns.resolveTxt(name), [] as string[][], errors, `TXT ${name}`)).map((c) => c.join(''));
  const snap: DnsSnapshot = {
    domain, returnPathHost: rp,
    dkim: { txt: await txt(`resend._domainkey.${domain}`), cname: await lookup(() => dns.resolveCname(`resend._domainkey.${domain}`), [] as string[], errors, `CNAME resend._domainkey.${domain}`) },
    returnPath: { txt: await txt(rp), mx: (await lookup(() => dns.resolveMx(rp), [], errors, `MX ${rp}`)).map((m) => m.exchange), cname: await lookup(() => dns.resolveCname(rp), [] as string[], errors, `CNAME ${rp}`) },
    dmarc: { txt: await txt(`_dmarc.${domain}`) },
    lookupErrors: errors,
  };
  const r = evaluateAlexDns(snap);
  for (const x of r.findings) console.log(`[${x.level.toUpperCase().padEnd(7)}] ${x.message}`);
  console.log(r.ready ? '\nThe records Resend documents are present. Verification status is shown only in the Resend dashboard (Domains).' : '\nNot ready. Compare with the records shown in the Resend dashboard (Domains > your domain > Records).');
  process.exit(r.ready ? 0 : 1);
}
void main();
