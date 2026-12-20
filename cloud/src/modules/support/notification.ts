import { renderEmail, type EmailBlock } from '../../lib/email-layout';

// The "new support request" email the owner receives. It is built from the stored message, never trusted: every value is escaped by the shared layout, header-breaking
// characters are removed from the subject, the text is a bounded preview, and it states plainly what could and could not be verified about the sender.
export type SupportAttachmentInfo = { id: string; filename: string; content_type: string | null; size_bytes: number | null; status: string; risky: boolean };
export type SupportMessageView = {
  id: string; resendEmailId: string; messageId: string | null; inReplyTo: string | null; references: string | null; fromAddress: string; fromName: string | null; replyTo: string | null; to: string[];
  subject: string; text: string | null; html: string | null; bodyComplete: boolean; bodyTruncated: boolean; authSummary: string | null; receivedAt: Date; supportAddress: string;
};
const PREVIEW = 1500;
const oneLine = (v: string, n: number): string => v.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const psq = (v: string): string => `'${v.replace(/'/g, "''").replace(/[\r\n]+/g, ' ')}'`;       // a PowerShell single-quoted string
const size = (n: number | null): string => (n === null ? '?' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

export function replySubject(subject: string): string { const s = oneLine(subject, 200); return s === '' ? 'Re: your message to Petali Support' : /^re:/i.test(s) ? s : `Re: ${s}`; }

export function supportNotificationEmail(m: SupportMessageView, atts: SupportAttachmentInfo[], stripHtml: (h: string) => string): { subject: string; html: string; text: string } {
  const who = m.fromName ? `${oneLine(m.fromName, 120)} <${m.fromAddress}>` : m.fromAddress;
  const subj = oneLine(m.subject, 150) || '(no subject)';
  let body = (m.text && m.text.trim()) || (m.html ? stripHtml(m.html) : '');
  const preview = body.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const cut = preview.length > PREVIEW; body = cut ? `${preview.slice(0, PREVIEW)} ...` : preview;
  const blocks: EmailBlock[] = [
    { t: 'p', text: `A new message arrived at ${m.supportAddress || 'the support address'}.` },
    { t: 'details', rows: [['From', who], ['Subject', subj], ['Received', `${m.receivedAt.toISOString().replace('T', ' ').slice(0, 16)} UTC`], ['Sender check', m.authSummary ?? 'not reported'], ['Message-ID', m.messageId ?? '(none)'], ['Reference', `${m.id} / ${m.resendEmailId}`]] },
  ];
  const failed = m.authSummary !== null && /(spf|dkim|dmarc)=(fail|softfail|none|permerror|temperror)/.test(m.authSummary);
  if (m.authSummary === null || failed) blocks.push({ t: 'warn', text: m.authSummary === null ? 'The sender could not be verified (no SPF/DKIM result was reported). Anyone can write any From address: check who it is before you act on it.' : `The sender check did not pass (${m.authSummary}). The From address may be forged: do not trust it.` });
  if (m.replyTo && m.replyTo.toLowerCase().indexOf(m.fromAddress.toLowerCase()) === -1) blocks.push({ t: 'warn', text: `The message asks for replies to ${oneLine(m.replyTo, 200)}, which is a different address from the sender. Your reply script answers the From address unless you choose otherwise.` });
  if (!m.bodyComplete) blocks.push({ t: 'warn', text: 'The full message could not be fetched yet. It is stored and will be completed on the next attempt; the original is also in your Resend dashboard (Emails, Receiving).' });
  blocks.push({ t: 'p', text: body ? `Message${cut || m.bodyTruncated ? ' (shortened)' : ''}:\n\n${body}` : 'The message has no text.' });
  if (atts.length) blocks.push({ t: 'details', rows: atts.map((a): [string, string] => [a.filename, `${a.content_type ?? 'unknown type'}, ${size(a.size_bytes)}, ${a.status === 'stored' ? 'stored' : a.status === 'blocked_type' ? 'NOT stored: executable or macro file type' : a.status === 'too_large' ? 'NOT stored: too large' : a.status === 'pending' ? 'waiting' : 'could not be downloaded yet'}${a.risky ? ' (risky type: do not open)' : ''}`]) }, { t: 'note', text: 'Attachments are never opened or served by Petali. Stored ones are read with `npm run support:attachment` on a machine that can reach the database.' });
  const cmd = `.\\Send-PetaliSupportReply.ps1 -To ${psq(m.fromAddress)} -Subject ${psq(replySubject(m.subject))}${m.messageId ? ` -InReplyTo ${psq(m.messageId)}` : ''}${(m.references || m.messageId) ? ` -References ${psq([m.references, m.messageId].filter(Boolean).join(' ').slice(0, 900))}` : ''} -Body 'Hello, ...'`;
  blocks.push({ t: 'code', value: cmd, caption: 'Reply from PowerShell (see tools/support/README.md)' });
  const r = renderEmail({ lang: 'en', brand: 'Petali Support', title: 'New support request', preheader: `${oneLine(m.fromName ?? m.fromAddress, 60)}: ${subj}`, wide: true, blocks, footer: ['Support notification for the Petali owner. It contains a user\'s message: do not forward it.'] });
  return { subject: `[Petali Support] ${subj}`, html: r.html, text: r.text };
}
