// Builds privacy.html, terms.html (website root) and assets/legal.css from legal/*.md and the Feedback page's stylesheet (assets/feedback.css). Dependency-free. Run: node tools/build-legal.mjs  (add --check to verify the committed pages are current).
// The Markdown files are the single source of truth; the HTML is generated and committed so Netlify needs no extra build step for it.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The public pages are English only and always light (the same as the rest of the marketing website). The Czech sources (legal/*.cs.md) are kept for review and are NOT published. Nothing internal reaches a page:
// a [[CONFIRM]] marker anywhere in a source stops the build, and open questions live only in legal/OWNER-REVIEW.md.

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function inline(src) {
  let s = esc(src);
  if (/\[\[CONFIRM/.test(src)) throw new Error('A [[CONFIRM]] marker is left in a legal source. Resolve it (or move the question to legal/OWNER-REVIEW.md) before building.');
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, t, u) => `<a href="${u}">${t}</a>`);
  return s;
}
export function mdToHtml(md) {
  const lines = md.replace(/\r/g, '').split('\n'); const out = []; let i = 0; const ids = new Map();
  const slug = (t) => { let b = t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 's'; const n = (ids.get(b) || 0) + 1; ids.set(b, n); return n > 1 ? `${b}-${n}` : b; };
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i += 1; continue; }
    let m;
    if ((m = /^(#{1,3}) (.*)$/.exec(l))) { const n = m[1].length; out.push(`<h${n} id="${slug(m[2])}">${inline(m[2])}</h${n}>`); i += 1; continue; }
    if (l.startsWith('|')) {
      const rows = []; while (i < lines.length && lines[i].startsWith('|')) { rows.push(lines[i]); i += 1; }
      const cells = (r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = cells(rows[0]); const body = rows.slice(2).map(cells);
      out.push(`<div class="tbl"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`); continue;
    }
    if (/^- /.test(l)) { const items = []; while (i < lines.length && /^- /.test(lines[i])) { items.push(lines[i].slice(2)); i += 1; } out.push(`<ul>${items.map((x) => `<li>${inline(x)}</li>`).join('')}</ul>`); continue; }
    const para = []; while (i < lines.length && lines[i].trim() && !/^(#{1,3} |- |\|)/.test(lines[i])) { para.push(lines[i]); i += 1; }
    out.push(`<p>${para.map(inline).join('<br>')}</p>`);
  }
  return out.join('\n');
}

const PAGES = {
  privacy: { file: 'privacy.html', en: 'legal/privacy-policy.en.md', cs: 'legal/privacy-policy.cs.md', title: 'Privacy Policy', other: 'terms' },
  terms: { file: 'terms.html', en: 'legal/terms-of-service.en.md', cs: 'legal/terms-of-service.cs.md', title: 'Terms of Service', other: 'terms' },
};
PAGES.privacy.other = 'terms'; PAGES.terms.other = 'privacy';
const UI = { toc: 'On this page', eyebrow: { privacy: 'Your data · your rights', terms: 'Rules of use' }, other: { privacy: 'Privacy Policy', terms: 'Terms of Service' } };

// The Markdown renders to a flat list of blocks, shown the way the Support and Feedback pages show theirs: an intro, then one card per numbered section.
const LEADING_NUMBER = /^\s*\d+\s*[.)]\s*/;
export function sections(html) {
  const parts = html.split(/(?=<h2 id=")/);
  const intro = parts[0].startsWith('<h2') ? '' : parts.shift();
  // Numbering is generated HERE, from the order of the sections, and never taken from the text. The Markdown headings carry a hand-typed number ("## 3. Data ...");
  // the contents list used to be an <ol> that numbered them AGAIN, which showed "3. 3. Data ...". Now the typed number is removed from the heading text and the
  // position decides: every section has exactly one number, the contents list and the headings always agree, and adding, removing or moving a section renumbers
  // everything without editing a single number by hand. (Anchors keep the ids made from the original heading, so links that already exist keep working.)
  const toc = []; let n = 0;
  const cards = parts.map((p) => {
    const m = /^<h2 id=\"([^\"]+)\">(.*?)<\/h2>/.exec(p); if (!m) return `<section class=\"card\">${p}</section>`;
    n += 1; const typed = /^\s*(\d+)\s*[.)]\s*/.exec(m[2].replace(/<[^>]+>/g, ''));
    if (typed && Number(typed[1]) !== n) console.warn(`legal: section ${n} ("${m[1]}") is typed as "${typed[1]}." in the Markdown; the page shows ${n}. Check any "section ${typed[1]}" mention in the text.`);
    const title = m[2].replace(LEADING_NUMBER, '');
    toc.push({ id: m[1], n, text: title.replace(/<[^>]+>/g, '') });
    return `<section class=\"card\">${p.replace(m[0], `<h2 id=\"${m[1]}\"><span class=\"sec-num\">${n}.</span> ${title}</h2>`)}</section>`;
  });
  return { intro, toc, cards: cards.join('\n') };
}

// The legal pages are built on the Feedback page (feedback.html), the design reference: this generator does NOT re-draw that design, it READS feedback.html and assets/feedback.css at build
// time and reuses the actual implementation: the complete stylesheet (tokens, page gradient, Fraunces / Work Sans / JetBrains Mono, wrap, header, logo mark, beta tag,
// back link, intro, card, buttons, footer rules), the local fonts stylesheet, and the header markup. Whatever is changed on the Feedback page is therefore changed here
// at the next build (and the tests fail if a committed page is out of date). Only what a long legal document needs and a form does not is added below, written with the
// Feedback page's own tokens: the contents list, tables, the stacked section cards, the related-pages row, a phone padding rule and print rules.
const FEEDBACK = readFileSync(join(ROOT, 'feedback.html'), 'utf8');
const need = (m, what) => { if (!m) throw new Error(`feedback.html no longer has ${what}: the legal pages are built from it`); return m; };
// The form controls and their states exist only for the feedback form: their rules are left out, everything else is the page's own CSS, byte for byte.
const FORM_ONLY = /(^|[\s,>+~])(\.field|\.type-row|input|textarea|\.hp|\.status|#successState|::placeholder)\b|::placeholder/;
const FEEDBACK_CSS = readFileSync(join(ROOT, 'assets', 'feedback.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((r) => r.trim()).filter((r) => r && r.includes('{') && !FORM_ONLY.test(r.slice(0, r.indexOf('{')))).map((r) => `${r}}`).join('\n');
need(FEEDBACK.includes('href="/fonts/fonts.css"') ? 1 : 0, 'the local fonts stylesheet (/fonts/fonts.css)');
// The header of the Feedback page (back link + logo). Its back link is not closed in the source (browsers close it implicitly), and its links are relative to the site root.
const HEADER = need(/<header class="site">[\s\S]*?<\/header>/.exec(FEEDBACK), 'its header')[0]
  .replace(/Back to petali(?!<\/a>)/, 'Back to petali</a>').replace(/href="index\.html"/g, 'href="/"').replace(/src="logo-mark\.png"/g, 'src="/logo-mark.png"');
const LEGAL_CSS = `
/* ---- legal documents: additions to the Feedback page's styles, using its tokens ---- */
html{scroll-padding-top:20px}:root{color-scheme:only light}:focus-visible{outline:2px solid var(--leaf-dark);outline-offset:3px}
.legal-intro{margin-bottom:22px}.legal-intro .meta{font-family:var(--mono);font-size:.78rem;color:var(--ink-soft);margin:0}.legal-intro p{max-width:none}
.toc{background:var(--card);border:1px solid var(--card-border);border-radius:var(--radius);padding:16px 22px;margin:0 0 18px;box-shadow:var(--shadow)}
.toc summary{cursor:pointer;font-weight:700;font-size:.95rem}.toc ol{margin:12px 0 0;padding-left:0;list-style:none}.toc li{margin:5px 0;font-size:.9rem}.toc a{color:var(--leaf-dark);text-decoration:none}.toc a:hover{text-decoration:underline}
article .card{scroll-margin-top:20px}article .card+.card{margin-top:16px}
.card h2{font-size:clamp(1.2rem,2.4vw,1.4rem);line-height:1.2;margin-bottom:.6em}.card h3{font-size:1.08rem;margin-top:1.2em}
.card p{margin:0 0 1em}.card p:last-child,.card ul:last-child{margin-bottom:0}.card ul{padding-left:1.25em;margin:0 0 1em}.card li{margin:.35em 0}.card a{color:var(--leaf-dark);overflow-wrap:anywhere}
code{font:.88em var(--mono);background:rgba(29,51,40,0.07);padding:1px 6px;border-radius:6px;overflow-wrap:anywhere}
.tbl{overflow-x:auto;margin:14px 0;border:1px solid var(--card-border);border-radius:12px;background:#fff}
table{border-collapse:collapse;width:100%;font-size:.88rem;min-width:460px}th,td{border-bottom:1px solid var(--card-border);padding:10px 14px;text-align:left;vertical-align:top}th{background:var(--leaf-pale);font-weight:700}tr:last-child td{border-bottom:0}
.related{margin:26px 0 0;display:flex;gap:10px;flex-wrap:wrap}.related .btn{width:auto;text-decoration:none;font-size:.86rem;padding:11px 20px}
.btn.ghost{background:transparent;color:var(--ink);border:1px solid var(--card-border)}.btn.ghost:hover{border-color:var(--leaf-dark);box-shadow:none}
/* sections are numbered by the generator (see sections()): one number, tabular so 9 and 10 line up */
.sec-num{display:inline-block;min-width:1.9em;color:var(--leaf-dark);font-variant-numeric:tabular-nums}.card h2 .sec-num{min-width:0;margin-right:.3em}
/* footer: the page's own sans-serif, left-aligned with the content column, one hairline above, links and the copyright line on one row (stacked on a phone) */
footer{margin:40px 0 0;padding:0 0 52px;text-align:left;font-family:var(--sans);font-size:.86rem;line-height:1.6;color:var(--ink-soft)}
footer .foot-in{display:flex;flex-wrap:wrap;gap:10px 28px;align-items:center;justify-content:space-between;border-top:1px solid var(--card-border);padding-top:22px}
footer nav{display:flex;flex-wrap:wrap;gap:6px 20px}footer p{margin:0}
footer a{color:var(--ink);font-weight:600;text-decoration:none}footer a:hover,footer a:focus-visible{color:var(--leaf-dark);text-decoration:underline;text-underline-offset:3px}footer a[aria-current=\"page\"]{color:var(--leaf-dark)}
footer p a{color:var(--ink-soft)}
@media (max-width:620px){footer .foot-in{flex-direction:column;align-items:flex-start}}
@media (max-width:620px){.wrap{padding:0 16px}.card{padding:22px 18px;border-radius:18px}.related .btn{flex:1 1 auto}}
@media print{header.site,.toc,.related,footer{display:none}body{background:#fff}.card{box-shadow:none;border:0;padding:0}}
`;
const CSS = `${FEEDBACK_CSS}\n${LEGAL_CSS}`;

function page(key) {
  const P = PAGES[key];
  const { intro, toc, cards } = sections(mdToHtml(readFileSync(join(ROOT, P.en), 'utf8')));
  const introText = intro.replace(/<h1[^>]*>.*?<\/h1>\s*/s, '');
  const tocHtml = `<details class="toc" open><summary>${esc(UI.toc)}</summary><ol>${toc.map((t) => `<li><a href="#${t.id}"><span class="sec-num">${t.n}.</span> ${esc(t.text)}</a></li>`).join('')}</ol></details>`;
  const cur = (k) => (k === key ? ' aria-current="page"' : '');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(P.title)} · Petali</title>
<meta name="description" content="${esc(P.title)}: Petali, Petali Lite, Petali ID and the Petali website.">
<meta name="robots" content="index,follow">
<meta name="color-scheme" content="only light">
<link rel="canonical" href="https://petali.netlify.app/${key}">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png?v=2">
<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16.png?v=2">
<link rel="apple-touch-icon" href="/apple-touch-icon.png?v=2">
<link rel="stylesheet" href="/fonts/fonts.css">
<link rel="stylesheet" href="/assets/legal.css">
</head>
<body>
${HEADER}
<main><div class="wrap">
<div class="intro legal-intro"><div class="eyebrow">${esc(UI.eyebrow[key])}</div><h1>${esc(P.title)}</h1>${introText}</div>
${tocHtml}
<article>
${cards}
</article>
<nav class="related" aria-label="Related pages"><a class="btn" href="/${P.other}">${esc(UI.other[P.other])}</a><a class="btn ghost" href="/support">Support Petali</a><a class="btn ghost" href="/feedback">Feedback</a><a class="btn ghost" href="/">Petali website</a></nav>
</div></main>
<footer>
  <div class="wrap"><div class="foot-in">
    <nav aria-label="Legal and support"><a href="/privacy"${cur('privacy')}>Privacy Policy</a><a href="/terms"${cur('terms')}>Terms of Service</a><a href="/feedback">Feedback</a><a href="/support">Support Petali</a></nav>
    <p>© 2026 <a href="https://milanfridrich.is-a.dev">Milan Fridrich</a> · support@alex.lives-in-the.cloud</p>
  </div></div>
</footer>
</body>
</html>
`;
}

export function buildAll() { return { ...Object.fromEntries(Object.entries(PAGES).map(([k, P]) => [P.file, page(k)])), 'assets/legal.css': CSS }; }

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const built = buildAll(); let stale = 0;
  for (const [file, html] of Object.entries(built)) {
    const p = join(ROOT, file);
    if (process.argv.includes('--check')) { if (!existsSync(p) || readFileSync(p, 'utf8') !== html) { console.error(`${file} is out of date: run node tools/build-legal.mjs`); stale += 1; } }
    else { writeFileSync(p, html); console.log(`wrote ${file} (${html.length} bytes)`); }
  }
  if (stale) process.exit(1);
}
