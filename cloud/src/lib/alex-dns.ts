// Read-only evaluation of the DNS records Alex's Resend domain needs. It only INTERPRETS a snapshot that the caller collected (scripts/alex-dns-check.ts does the lookups);
// it never changes DNS and never claims what the exact record values must be: those are generated per domain in the Resend dashboard (Domains > Records) and
// differ between accounts and creation dates (TXT + MX, or CNAME for newer domains). What is checked is only that the KINDS of records Resend documents are present.
export type DnsSnapshot = {
  domain: string;
  returnPathHost: string;                                              // "send.<domain>" unless a custom Return-Path subdomain was chosen in Resend
  dkim: { txt: string[]; cname: string[] };                            // resend._domainkey.<domain>
  returnPath: { txt: string[]; mx: string[]; cname: string[] };        // <returnPathHost>
  dmarc: { txt: string[] };                                            // _dmarc.<domain>
  lookupErrors: string[];                                              // resolver failures other than "no such record" (so "unknown" is never reported as "missing")
};
export type DnsFinding = { id: string; level: 'ok' | 'missing' | 'warning' | 'unknown'; message: string };

export function evaluateAlexDns(s: DnsSnapshot): { ready: boolean; findings: DnsFinding[] } {
  const f: DnsFinding[] = [];
  if (s.lookupErrors.length) f.push({ id: 'lookup', level: 'unknown', message: `DNS lookups failed (${s.lookupErrors.join(', ')}): this result cannot show that records are missing.` });
  const dkimOk = s.dkim.txt.some((t) => /(^|;\s*)p=[A-Za-z0-9+/=]{20,}/.test(t)) || s.dkim.cname.length > 0;
  f.push(dkimOk ? { id: 'dkim', level: 'ok', message: `DKIM record found at resend._domainkey.${s.domain}.` } : { id: 'dkim', level: 'missing', message: `No DKIM record at resend._domainkey.${s.domain} (Resend shows a TXT record starting with p=..., or a CNAME for newer domains).` });
  const spfTxt = s.returnPath.txt.some((t) => /^v=spf1\b/i.test(t));
  const spfMx = s.returnPath.mx.length > 0;
  const spfCname = s.returnPath.cname.length > 0;
  if (spfCname || (spfTxt && spfMx)) f.push({ id: 'return-path', level: 'ok', message: `Return-Path / SPF records found at ${s.returnPathHost}${spfCname ? ' (CNAME)' : ' (TXT + MX)'}.` });
  else if (spfTxt || spfMx) f.push({ id: 'return-path', level: 'missing', message: `${s.returnPathHost} has only ${spfTxt ? 'the SPF TXT' : 'the MX'} record: Resend needs both (older domains) for SPF to verify.` });
  else f.push({ id: 'return-path', level: 'missing', message: `No SPF TXT + MX (or CNAME) records at ${s.returnPathHost}.` });
  if (s.returnPath.cname.length && (s.returnPath.txt.length || s.returnPath.mx.length)) f.push({ id: 'cname-conflict', level: 'warning', message: `${s.returnPathHost} has a CNAME together with other records: a CNAME cannot coexist with other records on the same name.` });
  const dmarc = s.dmarc.txt.find((t) => /^v=DMARC1\b/i.test(t));
  f.push(dmarc ? { id: 'dmarc', level: 'ok', message: `DMARC record found at _dmarc.${s.domain}.` } : { id: 'dmarc', level: 'warning', message: `No DMARC record at _dmarc.${s.domain}. Recommended by Resend (not required for sending); start with a monitoring policy such as p=none.` });
  const ready = f.every((x) => x.level === 'ok' || x.level === 'warning') && !f.some((x) => x.level === 'unknown');
  return { ready, findings: f };
}
