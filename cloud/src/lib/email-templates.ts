// Petali's transactional emails. Every message is built from the shared layout (email-layout.ts): same brand row, card, typography, colours, button and
// footer. Verification, sign-in code, new sign-in, two-factor notices and account deletion exist in English and Czech (the account's language);
// family invitations and newsletters are English as before (the newsletter text itself is written by the owner).
import { esc, renderEmail, type EmailLang } from './email-layout';

export { esc };
type Mail = { subject: string; text: string; html: string };
const lang = (l: string | null | undefined): EmailLang => (l === 'cs' ? 'cs' : 'en');
const hello = (l: EmailLang, name: string | null) => (l === 'cs' ? (name ? `Dobrý den, ${name},` : 'Dobrý den,') : name ? `Hi ${name},` : 'Hi,');

// ---- email verification --------------------------------------------------------------------------------------------------------------------------------
export type VerificationEmailInput = { displayName: string | null; link: string; ttlHours: number; lang?: string | null };
export function verificationEmail({ displayName, link, ttlHours, lang: l0 }: VerificationEmailInput): Mail {
  const l = lang(l0);
  const T = l === 'cs'
    ? { subject: 'Potvrďte svůj e-mail pro Petali ID', title: 'Potvrďte svůj e-mail', pre: 'Dokončete založení Petali ID.', intro: 'Vítejte v Petali. Potvrďte svou e-mailovou adresu a dokončete založení Petali ID.', button: 'Potvrdit e-mail', ttl: `Odkaz platí ${ttlHours} hodin. Pokud mu vyprší platnost, můžete si na přihlašovací stránce Petali ID vyžádat nový.`, ignore: 'Pokud jste Petali ID nezakládali vy, zprávu ignorujte. Dokud se odkaz neotevře, nic se nestane.' }
    : { subject: 'Confirm your email for Petali ID', title: 'Confirm your email', pre: 'Finish setting up your Petali ID.', intro: 'Welcome to Petali. Confirm your email address to finish setting up your Petali ID.', button: 'Confirm email', ttl: `This link works for ${ttlHours} hours. If it expires, request a new one from the Petali ID sign-in page.`, ignore: 'If you did not create a Petali ID you can ignore this message. Nothing happens until the link is opened.' };
  const r = renderEmail({ lang: l, brand: 'Petali ID', title: T.title, preheader: T.pre, blocks: [{ t: 'p', text: `${hello(l, displayName)}\n${T.intro}` }, { t: 'button', label: T.button, url: link }, { t: 'note', text: T.ttl }, { t: 'note', text: T.ignore }] });
  return { subject: T.subject, ...r };
}

// ---- sign-in code (email two-factor) --------------------------------------------------------------------------------------------------------------------
export type LoginCodeEmailInput = { displayName: string | null; code: string; ttlMinutes: number; purpose: 'login' | 'enable'; lang?: string | null };
export function loginCodeEmail({ displayName, code, ttlMinutes, purpose, lang: l0 }: LoginCodeEmailInput): Mail {
  const l = lang(l0);
  const T = l === 'cs'
    ? { subject: purpose === 'enable' ? 'Kód pro zapnutí ověření e-mailem – Petali ID' : 'Váš přihlašovací kód do Petali ID', title: purpose === 'enable' ? 'Zapnutí ověření e-mailem' : 'Přihlašovací kód', pre: `Váš kód: ${code}`, intro: purpose === 'enable' ? 'Pro zapnutí dvoufázového ověření e-mailem opište do Petali tento kód:' : 'Pro dokončení přihlášení do Petali ID opište tento kód:', cap: `Platí ${ttlMinutes} minut a jde použít jen jednou.`, warn: purpose === 'enable' ? 'Pokud jste o zapnutí nežádali vy, kód nepoužívejte a zprávu ignorujte; nic se nezmění.' : 'Pokud jste se nepřihlašovali vy, někdo zná vaše heslo. Kód nikomu nesdělujte, změňte si heslo a v Petali ID odhlaste ostatní zařízení.', note: 'Petali vás nikdy nepožádá o kód e-mailem ani telefonem.' }
    : { subject: purpose === 'enable' ? 'Your code to turn on email verification – Petali ID' : 'Your Petali ID sign-in code', title: purpose === 'enable' ? 'Turn on email verification' : 'Your sign-in code', pre: `Your code: ${code}`, intro: purpose === 'enable' ? 'To turn on two-factor authentication by email, type this code into Petali:' : 'To finish signing in to Petali ID, type this code:', cap: `It works for ${ttlMinutes} minutes and only once.`, warn: purpose === 'enable' ? 'If you did not ask for this, do not use the code and ignore this message; nothing changes.' : 'If you did not try to sign in, someone knows your password. Do not share this code, change your password and sign out your other devices in Petali ID.', note: 'Petali will never ask you for this code by email or phone.' };
  const r = renderEmail({ lang: l, brand: 'Petali ID', title: T.title, preheader: T.pre, blocks: [{ t: 'p', text: `${hello(l, displayName)}\n${T.intro}` }, { t: 'code', value: code, caption: T.cap }, { t: 'warn', text: T.warn }, { t: 'note', text: T.note }] });
  return { subject: T.subject, ...r };
}

// ---- new sign-in notification -------------------------------------------------------------------------------------------------------------------------
export type NewLoginEmailInput = { displayName: string | null; whenUtc: string; browser: string; network: string | null; securityUrl: string; lang?: string | null };
export function newLoginEmail({ displayName, whenUtc, browser, network, securityUrl, lang: l0 }: NewLoginEmailInput): Mail {
  const l = lang(l0);
  const T = l === 'cs'
    ? { subject: 'Nové přihlášení do Petali ID', title: 'Nové přihlášení', pre: 'Do vašeho Petali ID se někdo přihlásil z nového zařízení.', intro: 'Do vašeho Petali ID jsme zaznamenali přihlášení z prohlížeče nebo zařízení, které jsme u tohoto účtu zatím neviděli.', when: 'Kdy (UTC)', dev: 'Prohlížeč / zařízení', net: 'Síť (zkrácená IP adresa)', ok: 'Pokud jste to byli vy, nemusíte nic dělat.', bad: 'Pokud jste se nepřihlašovali vy: změňte si heslo, v nastavení Petali ID odhlaste všechna ostatní zařízení a případně zapněte ověření e-mailem.', btn: 'Otevřít zabezpečení účtu', note: 'Podle těchto údajů nepoznáme, zda šlo o útok; zařízení jen nebylo dosud známé (například nový prohlížeč nebo smazané cookies). Polohu neurčujeme.' }
    : { subject: 'New sign-in to your Petali ID', title: 'New sign-in', pre: 'Someone signed in to your Petali ID from a new device.', intro: 'We noticed a sign-in to your Petali ID from a browser or device we have not seen on this account before.', when: 'When (UTC)', dev: 'Browser / device', net: 'Network (shortened IP address)', ok: 'If this was you, you do not need to do anything.', bad: 'If it was not you: change your password, sign out all other devices in your Petali ID settings, and consider turning on email verification.', btn: 'Open account security', note: 'This does not mean the sign-in was an attack: the device was simply not known yet (for example a new browser or cleared cookies). We do not determine a location.' };
  const rows: [string, string][] = [[T.when, whenUtc], [T.dev, browser]]; if (network) rows.push([T.net, network]);
  const r = renderEmail({ lang: l, brand: 'Petali ID', title: T.title, preheader: T.pre, blocks: [{ t: 'p', text: `${hello(l, displayName)}\n${T.intro}` }, { t: 'details', rows }, { t: 'p', text: T.ok }, { t: 'p', text: T.bad }, { t: 'button', label: T.btn, url: securityUrl }, { t: 'note', text: T.note }] });
  return { subject: T.subject, ...r };
}

// ---- two-factor switched on / off / recovery code used ------------------------------------------------------------------------------------------------
export type TwoFactorChangeEmailInput = { displayName: string | null; change: 'enabled' | 'disabled' | 'recovery_used'; securityUrl: string; lang?: string | null };
export function twoFactorChangeEmail({ displayName, change, securityUrl, lang: l0 }: TwoFactorChangeEmailInput): Mail {
  const l = lang(l0);
  const cs: Record<string, [string, string]> = { enabled: ['Ověření e-mailem je zapnuté', 'U vašeho Petali ID bylo zapnuto dvoufázové ověření e-mailem. Při každém přihlášení teď budeme žádat kód z e-mailu.'], disabled: ['Ověření e-mailem je vypnuté', 'U vašeho Petali ID bylo vypnuto dvoufázové ověření e-mailem. K přihlášení stačí heslo.'], recovery_used: ['Použili jste záložní kód', 'K přihlášení do vašeho Petali ID byl použit záložní kód. Každý kód jde použít jen jednou; nové si můžete vytvořit v nastavení zabezpečení.'] };
  const en: Record<string, [string, string]> = { enabled: ['Email verification is on', 'Two-factor authentication by email was turned on for your Petali ID. We will now ask for a code from your email at every sign-in.'], disabled: ['Email verification is off', 'Two-factor authentication by email was turned off for your Petali ID. Your password alone is enough to sign in.'], recovery_used: ['A recovery code was used', 'A recovery code was used to sign in to your Petali ID. Each code works once; you can create new ones in the security settings.'] };
  const [title, body] = (l === 'cs' ? cs : en)[change] as [string, string];
  const bad = l === 'cs' ? 'Pokud jste to nebyli vy, ihned si změňte heslo a odhlaste ostatní zařízení.' : 'If this was not you, change your password right away and sign out your other devices.';
  const r = renderEmail({ lang: l, brand: 'Petali ID', title, preheader: title, blocks: [{ t: 'p', text: `${hello(l, displayName)}\n${body}` }, { t: 'p', text: bad }, { t: 'button', label: l === 'cs' ? 'Otevřít zabezpečení účtu' : 'Open account security', url: securityUrl }] });
  return { subject: `${title} – Petali ID`, ...r };
}

// ---- family invitation ----------------------------------------------------------------------------------------------------------------------------------
export type FamilyInvitationEmailInput = { inviterName: string; familyName: string; role: 'parent' | 'child' | string; code: string; ttlDays: number };
// The invitation code is bound to the invited identity (a Petali ID, or a verified email address): it is useless to anybody else, and it works once.
export function familyInvitationEmail({ inviterName, familyName, role, code, ttlDays }: FamilyInvitationEmailInput): Mail {
  const subject = `${inviterName} invited you to the family "${familyName}" on Petali`;
  const r = renderEmail({
    lang: 'en', brand: 'Petali Family', title: `You are invited to "${familyName}"`, preheader: `${inviterName} invited you to a family on Petali.`,
    blocks: [
      { t: 'p', text: `Hi,\n${inviterName} invited you to join the family "${familyName}" on Petali (as: ${role}). Joining is your decision: nothing is shared with the family until you choose what to share, and you can leave at any time.` },
      { t: 'p', text: 'To accept: open Petali, go to Petali ID, then Family, and choose "I have an invitation code". Paste this code:' },
      { t: 'code', value: code },
      { t: 'note', text: `You need a Petali ID to join. If you do not have one yet, create it first (in the Petali app or on the Petali ID website), then enter the code. The code works once and for ${ttlDays} days. It only works for the account it was meant for.` },
      { t: 'note', text: 'If you do not know this person, ignore this message: nothing happens until you accept.' },
    ],
  });
  return { subject, ...r };
}

// ---- account deletion -----------------------------------------------------------------------------------------------------------------------------------
export function accountDeletedEmail({ displayName, lang: l0 }: { displayName: string | null; lang?: string | null }): Mail {
  const l = lang(l0);
  const T = l === 'cs'
    ? { subject: 'Váš účet Petali byl smazán', title: 'Účet byl smazán', body: 'Vaše Petali ID a data uložená pro něj v Petali Cloudu (počítače, synchronizovaná historie, nastavení a přihlášení) byla trvale smazána. Petali na vašem počítači funguje dál s daty uloženými v tomto počítači.', bad: 'Pokud jste to nebyli vy, ihned změňte heslo ke své e-mailové schránce: žádost podal někdo, kdo znal vaše heslo k Petali a vaše ID.', note: 'Tato zpráva je jediné, co o smazání posíláme, a vaši adresu si neuchováváme.' }
    : { subject: 'Your Petali account was deleted', title: 'Your account was deleted', body: 'Your Petali ID and the data stored in Petali Cloud for it (computers, synchronised history, settings and sign-ins) have been permanently deleted. Petali on your computer keeps working with the data stored on that computer.', bad: 'If you did not do this, change the password of this email address right away: someone with your Petali password and ID made the request.', note: 'This message is the only thing we send about it, and we do not keep your address.' };
  const r = renderEmail({ lang: l, brand: 'Petali ID', title: T.title, preheader: T.title, blocks: [{ t: 'p', text: `${hello(l, displayName)}\n${T.body}` }, { t: 'p', text: T.bad }, { t: 'note', text: T.note }] });
  return { subject: T.subject, ...r };
}

// ---- Petali Newsletter ----------------------------------------------------------------------------------------------------------------------------------
// The content comes from the owner (plain text, blank line = new paragraph). The footer is added HERE so no newsletter can be sent without the reason for
// receiving it, the sender and the unsubscribe link.
export type NewsletterEmailInput = { subject: string; body: string; unsubscribeUrl: string; settingsUrl: string };
export function newsletterEmail({ subject, body, unsubscribeUrl, settingsUrl }: NewsletterEmailInput): Mail {
  const paragraphs = body.replace(/\r\n/g, '\n').trim().split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const r = renderEmail({
    lang: 'en', brand: 'Petali Newsletter', title: subject, wide: true, preheader: paragraphs[0]?.slice(0, 120) ?? subject,
    blocks: [
      ...paragraphs.map((p): { t: 'p'; text: string } => ({ t: 'p', text: p })),
      { t: 'link', label: 'Unsubscribe with one click', url: unsubscribeUrl },
      { t: 'link', label: 'Manage it any time in your Petali ID settings', url: settingsUrl },
    ],
    footer: ['You are receiving the Petali Newsletter because you chose to subscribe to it in Petali ID. It is sent rarely, about once a month at most.', 'Petali, Milan Fridrich, Czech Republic. Contact: support@alex.lives-in-the.cloud'],
  });
  return { subject, ...r };
}

// ---- Alex conversation summary --------------------------------------------------------------------------------------------------------------------------
export function alexSummaryEmail({ lang: l0, body }: { lang?: string | null; body: string }): Mail {
  const l = lang(l0);
  const paragraphs = body.replace(/\r\n/g, '\n').trim().split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const title = l === 'cs' ? 'Tvoje konverzace s Alexem' : 'Your conversation with Alex';
  const r = renderEmail({ lang: l, brand: 'Alex', title, preheader: title, wide: true, blocks: paragraphs.map((p): { t: 'p'; text: string } => ({ t: 'p', text: p })),
    footer: [l === 'cs' ? 'Tuto zprávu jsi o sobě sám(a) vyžádal(a) v Petali u Alexe. Alex ti ji poslal jen na tvou ověřenou e-mailovou adresu.' : 'You asked Alex to send this to yourself in Petali. It was sent only to your verified email address.'] });
  return { subject: title, ...r };
}
