// Legal documents: the published pages are current, both languages say the same thing, and the retention periods promised in the Privacy Policy are the ones the
// backend's maintenance job really applies (the policy may not claim a period the code does not enforce).
import './helpers/inline-assets.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const { buildAll, mdToHtml } = await import(pathToFileURL(join(ROOT, 'tools/build-legal.mjs')).href);
const DOCS = { privacy: ['legal/privacy-policy.en.md', 'legal/privacy-policy.cs.md'], terms: ['legal/terms-of-service.en.md', 'legal/terms-of-service.cs.md'] };

describe('legal pages', () => {
  it('privacy.html and terms.html are generated from legal/*.md and are up to date (run: node tools/build-legal.mjs)', () => {
    for (const [file, html] of Object.entries(buildAll())) { assert.ok(existsSync(join(ROOT, file)), `${file} missing`); assert.equal(read(file), html, `${file} is stale`); }
  });
  it('English and Czech have the same structure: same number of sections, tables, list items and open-fact markers', () => {
    for (const [name, [en, cs]] of Object.entries(DOCS)) {
      const f = (md) => ({ h2: (md.match(/^## /gm) || []).length, rows: (md.match(/^\|/gm) || []).length, li: (md.match(/^- /gm) || []).length, confirm: (md.match(/\[\[CONFIRM/g) || []).length });
      assert.deepEqual(f(read(cs)), f(read(en)), `${name}: cs and en differ in structure`);
    }
  });
  it('no open fact can be published: a [[CONFIRM]] marker stops the build, and the pages carry no marker, no "to confirm" mark and no draft banner', () => {
    assert.throws(() => mdToHtml('a [[CONFIRM: private note]] b'), /CONFIRM/);
    for (const f of ['legal/privacy-policy.en.md', 'legal/privacy-policy.cs.md', 'legal/terms-of-service.en.md', 'legal/terms-of-service.cs.md']) assert.ok(!/\[\[CONFIRM/.test(read(f)), f);
    for (const f of ['privacy.html', 'terms.html']) { assert.ok(!/class="confirm"|class="banner"|to confirm/i.test(read(f)), f); }
  });
  it('the pages are routed, linked and escaped', () => {
    const toml = read('netlify.toml'); assert.match(toml, /from = "\/privacy"\s+to = "\/privacy\.html"\s+status = 200/); assert.match(toml, /from = "\/terms"\s+to = "\/terms\.html"\s+status = 200/);
    assert.match(read('index.html'), /href="\/privacy"[^>]*>Privacy Policy<\/a> · <a href="\/terms"[^>]*>Terms of Service/);
    assert.match(read('feedback.html'), /Petali Cloud[^<]*Resend[^<]*<a href="\/privacy">Privacy Policy/);
    assert.match(read('id/js/views-auth.js'), /I accept the[\s\S]*href: '\/terms'/); assert.match(read('id/js/views-more.js'), /href: '\/privacy'[\s\S]*href: '\/terms'/);
    assert.equal(mdToHtml('<script>alert(1)</script>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
  });
});

describe('the Privacy Policy matches the implementation', () => {
  const policy = read('legal/privacy-policy.en.md'); const maint = read('cloud/src/db/maintenance.ts');
  const retention = policy.slice(policy.indexOf('## 13.'), policy.indexOf('## 14.'));
  const row = (label) => { const m = new RegExp(`^\\| ${label}[^|]*\\| ([^|]+) \\|`, 'm').exec(retention); assert.ok(m, `no retention row: ${label}`); return m[1]; };
  it('retention periods equal the ones applied by the maintenance job', () => {
    const iv = (table) => { const m = new RegExp(`DELETE FROM ${table}[^\`]*interval '(\\d+) (day|days|month|months)'`).exec(maint); assert.ok(m, table); return `${m[1]} ${m[2].replace(/s$/, '')}`; };
    assert.match(row('Security events'), new RegExp(iv('security_events').replace('day', 'days')));
    assert.match(row('Sessions'), /30 days/); assert.equal(iv('sessions').startsWith('30'), true);
    assert.match(row('Family audit log'), new RegExp(`${iv('family_audit_log').split(' ')[0]} days`));
    assert.match(row('Finished invitations'), new RegExp(`${iv('family_invitations').split(' ')[0]} days`));
    assert.match(row('Anonymous deletion record'), new RegExp(`${iv('account_deletions').split(' ')[0]} months`));
    assert.match(row('Wrong-password counters'), /1 day/); assert.equal(iv('login_throttle'), '1 day');
  });
  it('what is described as erased on deletion is what the deletion code erases', () => {
    const svc = read('cloud/src/modules/account/service.ts'); const body = svc.slice(svc.indexOf('async function deleteAccount'));
    for (const piece of ['DELETE FROM users', 'family_audit_log SET ip_address = NULL', "'family_owner_must_transfer'", 'account_deletions', 'clearThrottles']) assert.ok(body.includes(piece), piece);
    assert.match(policy, /If you own a family with other members you must first hand over the ownership/);
  });
  it('does not claim things the software does not do', () => {
    for (const [phrase, why] of [[/advertis(ing|ers) partners?/i, 'ad partners'], [/we sell (your )?data/i, 'selling'], [/google analytics/i, 'analytics'], [/window titles? (are|is) (stored|recorded|sent)/i, 'window titles'], [/keystrokes? (are|is) (stored|recorded|sent)/i, 'keystrokes']]) assert.ok(!phrase.test(policy), why);
    const files = ['app/foreground-window.js', 'app/active-time.js'].map((f) => join(ROOT, '..', f)).filter(existsSync);
    for (const f of files) assert.ok(!/GetWindowText|MainWindowTitle|windowTitle\s*[:=]/.test(readFileSync(f, 'utf8')), `${f} must not read window titles (the policy says it never does)`);
  });
  it('the security-alert email is not promised (the software only stores the preference)', () => {
    const mailerUses = [...read('cloud/src/modules/auth/routes.ts').matchAll(/mailer\.send/g)].length + [...read('cloud/src/modules/account/service.ts').matchAll(/mailer\??\.send/g)].length;
    assert.ok(mailerUses >= 1); assert.match(policy, /does not currently send separate alert emails/);
  });
});

describe('operator identification: only the confirmed name and the official support address', () => {
  const FILES = Object.values(DOCS).flat();
  const NAME = /Milan(em)? Fridrich(em)?/; const SUPPORT = 'support@alex.lives-in-the.cloud';
  it('all four documents name the operator and give the official support address, in section 1 and in the contact section', () => {
    for (const f of FILES) {
      const md = read(f); const secs = md.split(/^## /m).slice(1); const first = secs[0]; const last = secs[secs.length - 1];
      assert.match(first, NAME, `${f}: section 1 names the operator`); assert.ok(first.includes(SUPPORT), `${f}: section 1 gives the support address`);
      assert.match(last, NAME, `${f}: contact section names the operator`); assert.ok(last.includes(SUPPORT), `${f}: contact section gives the support address`);
    }
  });
  it('the support address is the ONLY email address in the documents and the generated pages, and no personal mailbox is published', () => {
    for (const f of [...FILES, 'privacy.html', 'terms.html']) {
      const addrs = [...new Set((read(f).match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) || []))];
      assert.deepEqual(addrs, [SUPPORT], `${f}: ${addrs.join(', ')}`);
      assert.ok(!/gmail|fridrich3/i.test(read(f)), `${f}: a personal mailbox leaked`);
    }
  });
  it('no postal address, company ID, VAT number, phone number, legal form or country of residence is published for the operator', () => {
    const forbidden = [/\bIČO?\b|\bIČ\b|\bDIČ\b/, /\bVAT (no|number|id)/i, /(\+|00)\s?\d{2,3}[\s\d]{8,}/, /\b\d{3}\s?\d{2}\b\s+[A-ZŽŠČŘÝÁÍÉ][a-zžščřýáíéúůěďťň]+/, /\b(street|ulice|nám\.|náměstí|PSČ|postal address|sídlo|bydliště)\b/i, /\bsole trader\b|\bOSVČ\b|\bfyzick|\ban individual\b|\bprivate person\b|\bs\.r\.o\b/i, /operator[^.]{0,60}(Czech Republic|Česk)/i];
    for (const f of FILES) for (const re of forbidden) assert.ok(!re.test(read(f)), `${f} matches ${re}`);
  });
  it('the review notes are never published: no title attribute with a note, no "CONFIRM" text in the pages', () => {
    for (const f of ['privacy.html', 'terms.html']) {
      const html = read(f); assert.ok(!/CONFIRM/.test(html), f);
      for (const m of html.matchAll(/<mark class="confirm" title="([^"]*)"/g)) assert.equal(m[1], 'To be confirmed by the operator');
    }
  });
  it('the feedback form shows the support address as its visible contact (website)', () => {
    for (const f of ['feedback.html']) {
      const html = read(f); assert.ok(html.includes("const SUPPORT_ADDRESS = 'support@alex.lives-in-the.cloud'") && /or email ' \+ SUPPORT_ADDRESS \+ ' directly\./.test(html)); assert.ok(!/email milan\.fridrich3/.test(html), `${f}: visible fallback`);
    }
  });
  it('English and Czech state the same numbers where they describe defaults and retention (sections 5, 8, 13, 16, 17 of the Privacy Policy)', () => {
    const nums = (f) => { const secs = new Map(read(f).split(/^## /m).slice(1).map((x) => [Number(/^(\d+)\./.exec(x)[1]), x])); return [5, 8, 13, 16, 17].map((n) => (secs.get(n).match(/\b\d+\b/g) || []).join(',')); };
    assert.deepEqual(nums('legal/privacy-policy.cs.md'), nums('legal/privacy-policy.en.md'));
  });
});
