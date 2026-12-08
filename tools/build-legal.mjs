// Builds privacy.html and terms.html (website root) from legal/*.md. Dependency-free. Run: node tools/build-legal.mjs  (add --check to verify the committed pages are current).
// The Markdown files are the single source of truth; the HTML is generated and committed so Netlify needs no extra build step for it.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The public pages are English only and always light. The Czech sources (legal/*.cs.md) are kept for review and are NOT published. Nothing internal reaches a page:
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
function sections(html) {
  const parts = html.split(/(?=<h2 id=")/);
  const intro = parts[0].startsWith('<h2') ? '' : parts.shift();
  const toc = []; const cards = parts.map((p) => { const m = /^<h2 id="([^"]+)">(.*?)<\/h2>/.exec(p); if (m) toc.push({ id: m[1], text: m[2].replace(/<[^>]+>/g, '') }); return `<section class="card">${p}</section>`; });
  return { intro, toc, cards: cards.join('\n') };
}

// Same tokens as support.html / feedback.html (light only; there is deliberately no dark theme, no theme switch and no language switch on these pages).
const CSS = `
:root{--ink:#1d3328;--ink-soft:#5c7267;--leaf:#3f9c6d;--leaf-dark:#2c7a52;--leaf-pale:#dcefe1;--card:#ffffff;--card-border:rgba(29,51,40,.12);--shadow:0 14px 34px rgba(29,51,40,.07);--beta:#3b6fd6;--code:rgba(29,51,40,.07);--th:#eef6f0;--serif:"Fraunces",Georgia,"Times New Roman",serif;--sans:"Work Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--mono:"JetBrains Mono",ui-monospace,Consolas,monospace;color-scheme:only light}
*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:16px;color-scheme:only light}
body{margin:0;color:var(--ink);background:#ffffff;font-family:var(--sans);font-size:16px;line-height:1.6;-webkit-font-smoothing:antialiased;min-height:100vh}
h1,h2,h3{font-family:var(--serif);font-weight:600;letter-spacing:-.01em;color:var(--ink);margin:0 0 .4em}
a{color:var(--leaf-dark)}a:hover{text-decoration:none}
:focus-visible{outline:3px solid var(--leaf);outline-offset:2px;border-radius:6px}
.wrap{max-width:760px;margin:0 auto;padding:0 24px}
header.site{padding:26px 0 6px}
.back-link{font-family:var(--mono);font-size:.78rem;color:var(--ink-soft);text-decoration:none;display:inline-block;margin-bottom:14px}.back-link:hover{color:var(--ink)}
.logo{font-weight:800;font-size:1.15rem;display:flex;align-items:center;gap:9px;color:var(--ink);text-decoration:none}
.mark{width:34px;height:34px;border-radius:10px;overflow:hidden;display:block;flex:0 0 auto;box-shadow:0 4px 12px rgba(29,51,40,.16)}.mark img{width:100%;height:100%;display:block}
.beta-tag{font-size:.6rem;font-weight:800;letter-spacing:.05em;color:#ffffff;background:var(--beta);border-radius:100px;padding:3px 8px;margin-left:2px;text-transform:uppercase;vertical-align:2px}
.intro{margin:26px 0 22px}
.eyebrow{font:.74rem var(--mono);letter-spacing:.14em;text-transform:uppercase;color:var(--leaf-dark);display:block;margin-bottom:10px}
.intro h1{font-size:clamp(1.7rem,4vw,2.4rem);margin-bottom:.3em}
.intro p{color:var(--ink-soft);max-width:62ch;margin:0 0 .6em}
.toc{background:var(--card);border:1px solid var(--card-border);border-radius:16px;padding:14px 18px;margin-bottom:16px;box-shadow:var(--shadow)}
.toc summary{cursor:pointer;font-weight:700;font-size:.92rem}
.toc ol{margin:10px 0 0;padding-left:1.3em}.toc li{margin:4px 0;font-size:.92rem}.toc a{text-decoration:none}.toc a:hover{text-decoration:underline}
.card{background:var(--card);border:1px solid var(--card-border);border-radius:20px;padding:26px 28px;box-shadow:var(--shadow)}
.card+.card{margin-top:16px}
.card h2{font-size:1.28rem;margin-bottom:.6em}
.card p+p{margin-top:.8em}.card ul{padding-left:1.25em}.card li{margin:.3em 0}
code{font:.88em var(--mono);background:var(--code);padding:1px 6px;border-radius:6px;overflow-wrap:anywhere}
.tbl{overflow-x:auto;margin:12px 0;border:1px solid var(--card-border);border-radius:12px}
table{border-collapse:collapse;width:100%;font-size:.9rem;min-width:420px}th,td{border-bottom:1px solid var(--card-border);padding:9px 12px;text-align:left;vertical-align:top}th{background:var(--th);font-weight:700}tr:last-child td{border-bottom:0}
.links{margin:22px 0 0;display:flex;gap:10px;flex-wrap:wrap}
.links a{font-weight:700;font-size:.88rem;text-decoration:none;color:#ffffff;background:var(--leaf-dark);border-radius:100px;padding:10px 20px}
.links a.alt{background:#ffffff;color:var(--leaf-dark);border:1px solid var(--leaf-dark)}
.links a:hover{filter:brightness(1.06)}
footer.site{margin:34px 0 40px;text-align:center;font:.76rem var(--mono);color:var(--ink-soft)}
@media (max-width:620px){.wrap{padding:0 16px}.card{padding:20px 16px;border-radius:16px}.links a{flex:1 1 auto;text-align:center}}
@media print{.toc,.links{display:none}.card{box-shadow:none;border:0;padding:0}}
`.replace(/\n+/g, '\n').trim();

function page(key) {
  const P = PAGES[key];
  const { intro, toc, cards } = sections(mdToHtml(readFileSync(join(ROOT, P.en), 'utf8')));
  const introText = intro.replace(/<h1[^>]*>.*?<\/h1>\s*/s, '');
  const tocHtml = `<details class="toc" open><summary>${esc(UI.toc)}</summary><ol>${toc.map((t) => `<li><a href="#${t.id}">${esc(t.text)}</a></li>`).join('')}</ol></details>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(P.title)} · Petali</title>
<meta name="description" content="${esc(P.title)}: Petali, Petali Lite, Petali ID and the Petali website.">
<meta name="robots" content="index,follow">
<meta name="color-scheme" content="only light">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
<style>
${CSS}
</style>
</head>
<body>
<header class="site"><div class="wrap">
<a class="back-link" href="/">← Back to petali</a>
<a class="logo" href="/"><span class="mark"><img src="/logo-mark.png" alt="Petali logo" width="34" height="34"></span>petali<span class="beta-tag">Beta</span></a>
</div></header>
<main><div class="wrap">
<div class="intro"><span class="eyebrow">${esc(UI.eyebrow[key])}</span><h1>${esc(P.title)}</h1>${introText}</div>
${tocHtml}
<article>
${cards}
</article>
<nav class="links" aria-label="Related pages"><a href="/${P.other}">${esc(UI.other[P.other])}</a><a class="alt" href="/support">Support Petali</a><a class="alt" href="/feedback">Feedback</a><a class="alt" href="/">Petali website</a></nav>
</div></main>
<footer class="site"><div class="wrap">© 2026 Milan Fridrich · petali-support@googlegroups.com</div></footer>
</body>
</html>
`;
}

export function buildAll() { return Object.fromEntries(Object.entries(PAGES).map(([k, P]) => [P.file, page(k)])); }

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const built = buildAll(); let stale = 0;
  for (const [file, html] of Object.entries(built)) {
    const p = join(ROOT, file);
    if (process.argv.includes('--check')) { if (!existsSync(p) || readFileSync(p, 'utf8') !== html) { console.error(`${file} is out of date: run node tools/build-legal.mjs`); stale += 1; } }
    else { writeFileSync(p, html); console.log(`wrote ${file} (${html.length} bytes)`); }
  }
  if (stale) process.exit(1);
}
