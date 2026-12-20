// One shared layout for every Petali email (1.7.0 final corrections). Verification, sign-in code, new sign-in, two-factor notices, account deletion,
// family invitation, newsletter and Alex all go through renderEmail(), so they look like one product: the same card, brand row, typography, colours,
// spacing, call-to-action button and footer, and each message always has a plain-text alternative made from the same blocks.
// Visual identity follows the desktop app: deep green ink, mint sky, warm paper. Manrope falls back to the system sans (mail clients do not load web
// fonts). Inline CSS + tables only (what mail clients agree on); one small <style> block adds the narrow-screen padding and is optional for clients
// that strip it. Every dynamic value is HTML-escaped here; templates never concatenate raw input into markup.
export const esc = (v: string): string => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

export type EmailLang = 'en' | 'cs';
export type EmailBlock =
  | { t: 'p'; text: string }                                         // a paragraph; "\n" becomes a line break
  | { t: 'button'; label: string; url: string }                      // the one call to action
  | { t: 'code'; value: string; caption?: string }                   // a short code to type, or a long one to paste
  | { t: 'details'; rows: [label: string, value: string][] }         // "When / Browser / Network" style facts
  | { t: 'warn'; text: string }                                      // a calm callout (never alarmist)
  | { t: 'link'; label: string; url: string }                        // a small text link (unsubscribe, settings); the plain-text version prints "label: url"
  | { t: 'note'; text: string };                                     // small muted print

export type EmailSpec = {
  lang: EmailLang;
  brand: string;                    // "Petali ID", "Petali Family", "Petali Newsletter", "Alex"
  title: string;                    // the heading inside the card (also the <title>)
  preheader?: string;               // the grey preview line some clients show next to the subject
  blocks: EmailBlock[];
  footer?: string[];                // lines under the rule; the default one is added when empty
  wide?: boolean;                   // newsletters get a slightly wider card
};

const INK = '#17312c'; const GREEN = '#25664a'; const MUTED = '#55706a'; const LINE = '#cce8cc'; const PAPER = '#f9fbf5'; const SKY = '#ebf5e9';
const FONT = "Manrope,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"; const MONO = "'JetBrains Mono',Consolas,'Courier New',monospace";
const DEFAULT_FOOTER: Record<EmailLang, string> = { en: 'Petali sends this message because of an action on your Petali ID. Petali, Milan Fridrich, Czech Republic.', cs: 'Tuto zprávu posílá Petali kvůli akci ve vašem Petali ID. Petali, Milan Fridrich, Česká republika.' };


// The brand mark. A real logo image (never an emoji: emoji are drawn differently by every mail client, which is what made the old icon look wrong) hosted on the
// Petali website: email/petali-mark.png (the app icon) for Petali messages and email/alex-mark.png (the Alex leaf) for Alex. The image sits in a cell that already
// has the brand colour and the brand letter as alt text, so a client that blocks images still shows a tidy tile instead of a broken picture.
let assetBase = '';
export function configureEmailBranding(opts: { assetBaseUrl?: string | null }): void { assetBase = /^https?:\/\/[^\s"'<>]+$/.test(opts.assetBaseUrl ?? '') ? (opts.assetBaseUrl as string).replace(/\/+$/, '') : ''; }
function brandMark(brand: string): string {
  const alex = brand === 'Alex'; const letter = alex ? 'A' : 'P';
  if (!assetBase) return `<span style="display:block;width:36px;height:36px;line-height:36px;font-size:18px;font-weight:800;color:${alex ? GREEN : '#ffffff'};font-family:${FONT};">${letter}</span>`;
  return `<img src="${esc(`${assetBase}/email/${alex ? 'alex' : 'petali'}-mark.png`)}" width="36" height="36" alt="${alex ? 'Alex' : 'Petali'}" style="display:block;width:36px;height:36px;border:0;border-radius:10px;outline:none;text-decoration:none;font-size:16px;font-weight:800;line-height:36px;text-align:center;color:${alex ? GREEN : '#ffffff'};">`;
}

const para = (s: string) => esc(s).replace(/\n/g, '<br>');

function blockHtml(b: EmailBlock): string {
  switch (b.t) {
    case 'p': return `<tr><td class="px" style="padding:12px 28px 0;font-size:15px;line-height:1.6;color:${INK};">${para(b.text)}</td></tr>`;
    case 'button': return `<tr><td class="px" style="padding:22px 28px 4px;"><a href="${esc(b.url)}" style="display:inline-block;background:${GREEN};color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:13px 24px;border-radius:12px;">${esc(b.label)}</a></td></tr>`
      + `<tr><td class="px" style="padding:12px 28px 0;font-size:12px;line-height:1.6;color:${MUTED};word-break:break-all;"><a href="${esc(b.url)}" style="color:${GREEN};">${esc(b.url)}</a></td></tr>`;
    case 'code': return `<tr><td class="px" style="padding:16px 28px 0;"><div style="font-family:${MONO};font-size:${b.value.length <= 12 ? 28 : 13}px;font-weight:700;letter-spacing:${b.value.length <= 12 ? 6 : 0}px;text-align:center;background:${SKY};border:1px solid ${LINE};border-radius:12px;padding:14px;word-break:break-all;color:${INK};">${esc(b.value)}</div>${b.caption ? `<div style="padding-top:8px;font-size:12px;line-height:1.5;color:${MUTED};text-align:center;">${esc(b.caption)}</div>` : ''}</td></tr>`;
    case 'details': return `<tr><td class="px" style="padding:16px 28px 0;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid ${LINE};border-radius:12px;background:#ffffff;">${b.rows.map(([k, v], i) => `<tr><td style="padding:9px 14px;${i ? `border-top:1px solid ${LINE};` : ''}font-size:12px;color:${MUTED};width:38%;vertical-align:top;">${esc(k)}</td><td style="padding:9px 14px;${i ? `border-top:1px solid ${LINE};` : ''}font-size:14px;color:${INK};vertical-align:top;word-break:break-word;">${esc(v)}</td></tr>`).join('')}</table></td></tr>`;
    case 'warn': return `<tr><td class="px" style="padding:16px 28px 0;"><div style="background:#fff7e6;border:1px solid #f0d9a8;border-radius:12px;padding:12px 14px;font-size:14px;line-height:1.55;color:#5a4310;">${para(b.text)}</div></td></tr>`;
    case 'link': return `<tr><td class="px" style="padding:12px 28px 0;font-size:13px;line-height:1.6;color:${MUTED};">${esc(b.label)}: <a href="${esc(b.url)}" style="color:${GREEN};word-break:break-all;">${esc(b.url)}</a></td></tr>`;
    case 'note': return `<tr><td class="px" style="padding:14px 28px 0;font-size:13px;line-height:1.6;color:${MUTED};">${para(b.text)}</td></tr>`;
  }
}

function blockText(b: EmailBlock): string {
  switch (b.t) {
    case 'p': case 'note': return b.text;
    case 'warn': return `! ${b.text}`;
    case 'button': case 'link': return `${b.label}: ${b.url}`;
    case 'code': return `${b.value}${b.caption ? `\n(${b.caption})` : ''}`;
    case 'details': return b.rows.map(([k, v]) => `${k}: ${v}`).join('\n');
  }
}

export function renderEmail(spec: EmailSpec): { html: string; text: string } {
  const footer = spec.footer && spec.footer.length ? spec.footer : [DEFAULT_FOOTER[spec.lang]];
  const width = spec.wide ? 560 : 500;
  const pre = spec.preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:${SKY};">${esc(spec.preheader)}</div>` : '';
  const html = `<!doctype html><html lang="${spec.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(spec.title)}</title>`
    + `<style>@media (max-width:520px){.px{padding-left:18px!important;padding-right:18px!important}.outer{padding:14px 6px!important}}</style></head>\n`
    + `<body style="margin:0;padding:0;background:${SKY};">${pre}\n<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${SKY};"><tr><td class="outer" align="center" style="padding:28px 12px;">\n`
    + `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:${width}px;background:${PAPER};border:1px solid ${LINE};border-radius:18px;font-family:${FONT};color:${INK};">\n`
    + `<tr><td class="px" style="padding:24px 28px 4px;"><table role="presentation" cellspacing="0" cellpadding="0"><tr><td width="36" height="36" bgcolor="${spec.brand === 'Alex' ? SKY : GREEN}" style="width:36px;height:36px;background:${spec.brand === 'Alex' ? SKY : GREEN};border-radius:10px;text-align:center;">${brandMark(spec.brand)}</td><td style="padding-left:10px;font-size:18px;font-weight:700;color:${GREEN};">${esc(spec.brand)}</td></tr></table></td></tr>\n`
    + `<tr><td class="px" style="padding:14px 28px 0;font-size:22px;font-weight:700;line-height:1.25;color:${INK};">${esc(spec.title)}</td></tr>\n`
    + spec.blocks.map(blockHtml).join('\n')
    + `\n<tr><td class="px" style="padding:22px 28px 24px;"><div style="border-top:1px solid ${LINE};padding-top:14px;font-size:12px;line-height:1.6;color:${MUTED};">${footer.map((l) => esc(l)).join('<br>')}</div></td></tr>\n</table></td></tr></table></body></html>`;
  // The plain-text alternative starts with the message itself (the subject already carries the title).
  const text = [...spec.blocks.flatMap((b) => [blockText(b), '']), '--', ...footer, ''].join('\n');
  return { html, text };
}
