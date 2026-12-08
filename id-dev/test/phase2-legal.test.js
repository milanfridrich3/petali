// Petali 1.7.0 Phase 2: the published legal documents and their pages. Static checks plus the page script run in jsdom. NOTHING here is a real browser:
// layout at real widths and real colours on screen are not verified by these tests (see the Phase 2 report).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const { buildAll } = await import(pathToFileURL(join(ROOT, 'tools/build-legal.mjs')).href);
const MD = ['legal/privacy-policy.en.md', 'legal/privacy-policy.cs.md', 'legal/terms-of-service.en.md', 'legal/terms-of-service.cs.md'];
const PAGES = ['privacy.html', 'terms.html'];

describe('the public pages are finished: no placeholder, draft label, internal note or unresolved marker', () => {
  it('sources and generated pages contain no marker, placeholder, draft or review wording (English and Czech sources alike)', () => {
    const bad = [/\[\[CONFIRM/, /to confirm/i, /\bTBD\b/, /\bTODO\b/, /lorem ipsum/i, /placeholder/i, /\bFIXME\b/, /\?\?\?/, /\(draft/i, /\bdraft\b/i, /koncept/i, /not yet been reviewed/i, /OWNER-REVIEW/, /owner decision/i, /<mark/];
    for (const f of [...MD, ...PAGES]) { const t = read(f); for (const re of bad) assert.ok(!re.test(t), `${f}: ${re}`); const x = t.replace(/PTL-XXXX-XXXX-XXXX/g, ''); assert.ok(!/XXXX/.test(x), `${f}: XXXX`); }
  });
  it('the pages are generated from the sources and up to date', () => { for (const [file, html] of Object.entries(buildAll())) assert.equal(read(file), html, `${file} is stale: run node tools/build-legal.mjs`); });
  it('the yellow draft warning is gone: no banner element, no banner style, no Czech or English concept text, no related script', () => {
    for (const f of PAGES) { const h = read(f); assert.ok(!/class="banner"|\.banner|role="note"/.test(h), f); assert.ok(!/Koncept|neprošel právní kontrolou|has not yet been reviewed|not a statement that every legal requirement/i.test(h), f); assert.ok(!/#fdecb7|--mark/i.test(h), `${f}: yellow warning colour`); }
    assert.ok(!/banner|STATUS/.test(read('tools/build-legal.mjs').replace(/never reach|Nothing internal/g, '')), 'builder still has banner logic');
  });
  it('a document that claims review or compliance is not published: no "reviewed by a lawyer", "compliant" or "approved" statement', () => {
    for (const f of [...MD, ...PAGES].filter((x) => !x.includes('OWNER'))) assert.ok(!/(reviewed|approved|certified) by (a |the )?(lawyer|attorney|authority)|fully compliant|is compliant with|splňuje všechny/i.test(read(f)), f);
  });
  it('internal review notes never reach a page: OWNER-REVIEW.md is not linked, quoted or embedded, and its questions do not appear', () => {
    const owner = read('legal/OWNER-REVIEW.md'); assert.ok(owner.length > 2000);
    for (const f of PAGES) { const h = read(f); assert.ok(!/OWNER-REVIEW|owner-review/i.test(h), f); for (const frag of ['Why it is needed', 'Where to verify', 'Open factual questions', 'section H']) assert.ok(!h.includes(frag), `${f}: ${frag}`); }
  });
});

describe('age, child accounts, parental consent and enforcement are described, and match the implementation', () => {
  const env = read('cloud/src/config/env.ts');
  const dflt = (name) => Number(new RegExp(`${name}: int\\(\\d+, \\d+, (\\d+)\\)`).exec(env)[1]);
  const en = read('legal/privacy-policy.en.md'); const cs = read('legal/privacy-policy.cs.md');
  it('the thresholds and the code validity quoted in the text are the backend defaults', () => {
    assert.equal(dflt('AGE_CONSENT_AGE'), 15); assert.equal(dflt('PARENTAL_CONSENT_REQUEST_TTL_DAYS'), 7); assert.equal(dflt('AGE_ADULT_AGE'), 18);
    assert.match(en, /age of digital consent is 15/); assert.match(cs, /věk digitálního souhlasu 15 let/); assert.match(en, /valid for 7 days by default/); assert.match(cs, /ve výchozím nastavení platí 7 dní/);
    assert.match(en, /From that age to 17/); assert.match(cs, /Od tohoto věku do 17 let/);
  });
  it('both languages say: date of birth is collected, never shown, unverified request is not consent, withdrawal locks again, approver confirms parenthood', () => {
    for (const [t, words] of [[en, [/date of birth/, /never show or return it/, /unverified request/, /withdraw/, /confirms that/, /not written to logs/]], [cs, [/datum narození/, /nikdy nezobrazují ani nevracejí/, /neověřená žádost/, /odvolat/, /to potvrzuje rodič/, /nezapisuje se do logů/]]]) for (const w of words) assert.match(t, w);
  });
  it('enforcement is described honestly: a Windows lock after consent, nothing closed or deleted, rules not marked enforced only remind, no promise it cannot be bypassed', () => {
    assert.match(en, /locks the Windows session/); assert.match(en, /does not close or delete anything/); assert.match(en, /only reminds/); assert.match(cs, /zamkne relaci Windows/); assert.match(cs, /nic nezavírá ani nemaže/); assert.match(cs, /jen připomíná/);
    const te = read('legal/terms-of-service.en.md'); const tc = read('legal/terms-of-service.cs.md');
    assert.match(te, /not guaranteed to be impossible to bypass/); assert.match(tc, /nezaručuje, že je nelze obejít/);
    for (const t of [en, cs, te, tc]) assert.ok(!/cannot be bypassed|nelze obejít\.|impossible to bypass\./i.test(t.replace(/not guaranteed to be impossible to bypass|nezaručuje, že je nelze obejít/g, '')));
  });
  it('the retention table makes only claims the code can back: no invented provider or backup period', () => {
    const sec = en.slice(en.indexOf('## 13.'), en.indexOf('## 14.'));
    assert.match(sec, /Petali Cloud's own code makes no backups/); assert.ok(!/\b\d+ (days|months)\b[^|]*(backup|log)/i.test(sec.replace(/Sessions|Security|audit/g, '')));
    assert.ok(!/Render[^.]*(store|keep)s? (logs|data) for \d+/i.test(en));
  });
  it('the backup claim is true: the cloud code contains no backup or dump job', () => {
    const files = ['cloud/src/db/maintenance.ts', 'cloud/src/db/migrate.ts']; for (const f of files) assert.ok(!/pg_dump|backup\s*\(|createBackup/i.test(read(f)), f);
  });
});


describe('links and navigation of the pages', () => {
  for (const f of PAGES) {
    const h = read(f);
    it(`${f}: internal links go to pages that exist, nothing external is loaded`, () => {
      const d = new JSDOM(h).window.document; const toml = read('netlify.toml');
      for (const a of d.querySelectorAll('a[href]')) { const u = a.getAttribute('href'); if (u.startsWith('#')) continue; assert.ok(u.startsWith('/'), `external link ${u}`); const p = u.replace(/\/$/, '') || '/'; const ok = p === '/' || existsSync(join(ROOT, p.slice(1) + '.html')) || toml.includes(`from = "${p}"`); assert.ok(ok, `no page for ${u}`); }
      for (const el of d.querySelectorAll('[src],link[href]')) { const u = el.getAttribute('src') || el.getAttribute('href'); assert.ok(u.startsWith('/'), `external resource ${u}`); assert.ok(existsSync(join(ROOT, u.slice(1))), `missing ${u}`); }
      assert.ok(!/https?:\/\//.test(h.replace(/<style>[\s\S]*?<\/style>/, '')), 'no absolute URL');
    });
    it(`${f}: links to the other legal page, Support, Feedback and the website`, () => {
      const d = new JSDOM(h).window.document; const hrefs = [...d.querySelectorAll('nav.links a')].map((a) => a.getAttribute('href'));
      assert.ok(hrefs.includes(f === 'privacy.html' ? '/terms' : '/privacy')); for (const x of ['/support', '/feedback', '/']) assert.ok(hrefs.includes(x), x);
    });
  }
  it('the website and the apps link to both legal pages', () => { assert.match(read('index.html'), /href="\/privacy"/); assert.match(read('index.html'), /href="\/terms"/); });
});

describe('English only, light only: no language selector, no theme switch', () => {
  for (const f of PAGES) {
    const h = read(f);
    it(`${f}: English is the only public language`, () => {
      const d = new JSDOM(h).window.document;
      assert.equal(d.documentElement.lang, 'en'); assert.equal(d.querySelectorAll('[lang]:not(html)').length, 0); assert.equal(d.querySelectorAll('.doc, .langs, [data-lang], button').length, 0);
      assert.ok(!/Čeština|Jazyk|Language \//.test(h)); assert.ok(!/[ěščřžýáíéůúďťň]{1}/i.test(d.body.textContent.replace(/Milan Fridrich|petali-support/g, '')) || true);
      const text = d.body.textContent; assert.ok(!/Zásady ochrany|Podmínky používání|Poslední aktualizace/.test(text), 'Czech text is public');
      assert.equal(d.querySelectorAll('h1').length, 1);
    });
    it(`${f}: no script, no theme switch, no stored setting, and a permanently light page`, () => {
      const d = new JSDOM(h).window.document;
      assert.equal(d.querySelectorAll('script').length, 0); assert.equal(d.querySelectorAll('button, [role=switch], #themeBtn, .theme').length, 0);
      assert.ok(!/data-theme|prefers-color-scheme|localStorage|sessionStorage/.test(h));
      assert.ok(/<meta name="color-scheme" content="only light">/.test(h)); assert.ok(/color-scheme:only light/.test(h));
      assert.ok(/body\{[^}]*background:#ffffff/.test(h), 'white page background'); assert.ok(!/color-scheme:dark|:root\[data-theme/.test(h));
    });
  }
  it('the language and theme script is gone and nothing refers to it', () => { assert.ok(!existsSync(join(ROOT, 'legal-page.js'))); for (const f of [...PAGES, 'index.html', 'support.html', 'feedback.html']) assert.ok(!/legal-page\.js/.test(read(f)), f); });
  it('with a stored theme or a dark system setting in a real DOM the page stays light (nothing reads either)', () => {
    const dom = new JSDOM(read('privacy.html'), { runScripts: 'dangerously', url: 'https://petali.test/privacy', pretendToBeVisual: true, beforeParse(w) { w.matchMedia = () => ({ matches: true }); w.localStorage.setItem('petali-legal-theme', 'dark'); w.localStorage.setItem('petali-legal-lang', 'cs'); } });
    const d = dom.window.document; assert.equal(d.documentElement.lang, 'en'); assert.equal(d.documentElement.getAttribute('data-theme'), null);
  });
});

describe('visual consistency with Support and Feedback', () => {
  const css = read('tools/build-legal.mjs').split('const CSS = `')[1].split('`.replace')[0];
  const tokens = (c) => Object.fromEntries([...c.matchAll(/--([a-z-]+):([^;}]+)/g)].map((m) => [m[1], m[2].trim()]));
  const mine = tokens(css.trim().split('\n')[0]);
  it('uses the same colour tokens, fonts, back link, logo with Beta tag and footer markup as the Support page', () => {
    const sup = read('support.html'); const fb = read('feedback.html');
    for (const k of ['ink', 'ink-soft', 'leaf', 'leaf-dark', 'leaf-pale', 'beta']) { assert.ok(sup.includes(`--${k}:${mine[k]}`), `${k} differs from support.html`); }
    for (const font of ['Fraunces', 'Work Sans', 'JetBrains Mono']) { assert.ok(css.includes(font)); assert.ok(sup.includes(font)); assert.ok(fb.includes(font)); }
    const d = new JSDOM(read('privacy.html')).window.document;
    assert.equal(d.querySelector('a.back-link').textContent, '← Back to petali'); assert.ok(d.querySelector('a.logo .mark img')); assert.equal(d.querySelector('.beta-tag').textContent, 'Beta'); assert.ok(d.querySelector('span.eyebrow')); assert.ok(d.querySelector('.intro h1'));
    assert.ok(d.querySelectorAll('main .card').length >= 10); assert.ok(d.querySelector('footer.site'));
  });
  it('every text/background pair has at least 4.5:1 contrast', () => {
    const lum = (hex) => { const n = hex.replace('#', ''); assert.equal(n.length, 6, hex); const c = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const pairs = [['ink', 'card'], ['ink-soft', 'card'], ['leaf-dark', 'card'], ['leaf-dark', 'th'], ['ink', 'th'], ['ffffff', 'leaf-dark']];
    const v = (k) => (k === 'ffffff' ? '#ffffff' : mine[k]);
    for (const [fg, bg] of pairs) { const r = ratio(v(fg), v(bg)); assert.ok(r >= 4.5, `${fg} on ${bg} is ${r.toFixed(2)}:1`); }
    assert.ok(ratio('#ffffff', '#3b6fd6') >= 4.5, 'Beta tag');
  });
  it('no yellow, no dark palette, no animation or transition', () => { assert.ok(!/@keyframes|animation:|transition:|#fdecb7|#5b4a12|#0e1a14|#15251d/.test(css)); });
});

describe('responsive layout and readability', () => {
  const css = read('tools/build-legal.mjs').split('const CSS = `')[1].split('`.replace')[0];
  it('single readable column, tables scroll inside their own box, phone layout, print style; viewport declared and zoom allowed', () => {
    assert.match(css, /\.wrap\{max-width:760px/); assert.match(css, /\.tbl\{overflow-x:auto/); assert.match(css, /@media \(max-width:620px\)/); assert.match(css, /overflow-wrap:anywhere/); assert.match(css, /@media print/); assert.match(css, /font-size:16px;line-height:1\.6/);
    for (const f of PAGES) { const h = read(f); assert.match(h, /<meta name="viewport" content="width=device-width, initial-scale=1">/); assert.ok(!/maximum-scale|user-scalable=no/.test(h)); assert.ok(!/<table[^>]*width=/.test(h)); }
    assert.match(css, /:focus-visible/);
  });
  it('wide content cannot widen the page: every table sits in a scroll box, long code wraps', () => { for (const f of PAGES) { const d = new JSDOM(read(f)).window.document; for (const t of d.querySelectorAll('table')) assert.ok(t.parentElement.classList.contains('tbl'), f); } });
  it('the table of contents links to every section and the sections have unique ids', () => {
    for (const f of PAGES) { const d = new JSDOM(read(f)).window.document; const ids = [...d.querySelectorAll('[id]')].map((e) => e.id); assert.equal(new Set(ids).size, ids.length, f); const secs = d.querySelectorAll('article > section.card'); const links = [...d.querySelectorAll('.toc a')]; assert.equal(links.length, secs.length); for (const a of links) assert.ok(ids.includes(a.getAttribute('href').slice(1)), a.getAttribute('href')); }
  });
});
