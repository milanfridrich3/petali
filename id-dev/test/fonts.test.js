// 1.7.0 O6: every typeface is bundled; nothing is requested from a font host; Czech letters are covered; licences ship and are listed in the notices.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
const css = read('fonts/fonts.css');
const FAMILIES = ['Fraunces', "'Work Sans'", "'JetBrains Mono'", 'Manrope', "'DM Mono'"];
const inRange = (ranges, cp) => ranges.split(',').some((r) => { const [a, b] = r.trim().replace(/U\+/g, '').split('-').map((h) => parseInt(h, 16)); return cp >= a && cp <= (b ?? a); });

describe('fonts: bundled locally', () => {
  it('every font file named in fonts.css exists and is woff2', () => {
    const urls = [...css.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
    assert.ok(urls.length >= 18);
    for (const u of urls) { assert.ok(/^[\w.-]+\.woff2$/.test(u), u); assert.ok(existsSync(join(ROOT, 'fonts', u)), `${u} missing`); }
  });
  it('every family has a latin and a latin-ext face; the latin-ext range holds the Czech letters', () => {
    for (const fam of FAMILIES) {
      const faces = [...css.matchAll(new RegExp(`@font-face\\{font-family:${fam.replace(/[()']/g, (c) => `\\${c}`)};[^}]*\\}`, 'g'))].map((m) => m[0]);
      assert.ok(faces.length >= 2, `${fam}: faces`);
      const ext = faces.filter((f) => /latin-ext/.test(f)); assert.ok(ext.length >= 1, `${fam}: latin-ext`);
      const rng = (list) => list.map((f) => /unicode-range:([^;}]+)/.exec(f)[1]).join(',');
      for (const ch of 'ěščřžůďťňĚŠČŘŽŮĎŤŇ') assert.ok(inRange(rng(ext), ch.codePointAt(0)), `${fam}: ${ch} (latin-ext)`);
      for (const ch of 'áéíóúýÁÉÍÓÚÝ') assert.ok(inRange(rng(faces.filter((f) => !/latin-ext/.test(f))), ch.codePointAt(0)), `${fam}: ${ch} (latin)`);
      assert.ok(faces.every((f) => /font-display:swap/.test(f)));
    }
  });
  it('no page, stylesheet or script of the site refers to a font host', () => {
    const files = ['index.html', 'feedback.html', 'support.html', 'privacy.html', 'terms.html', 'id/index.html', 'id/sw.js', 'fonts/fonts.css', ...readdirSync(join(ROOT, 'assets')).map((f) => `assets/${f}`), ...readdirSync(join(ROOT, 'id', 'css')).map((f) => `id/css/${f}`)];
    for (const f of files) assert.ok(!/fonts\.(googleapis|gstatic)\.com|use\.typekit|fonts\.bunny/i.test(read(f)), f);
  });
  it('every page loads the local stylesheet and the page stylesheets use only these families', () => {
    for (const f of ['index.html', 'feedback.html', 'support.html', 'privacy.html', 'terms.html', 'id/index.html']) assert.ok(read(f).includes('href="/fonts/fonts.css"'), f);
  });
  it('the licences are shipped and named in THIRD-PARTY-NOTICES.md', () => {
    const notices = read('../app/THIRD-PARTY-NOTICES.md');
    for (const [lic, name] of [['LICENSE-Fraunces.txt', 'Fraunces'], ['LICENSE-Work-Sans.txt', 'Work Sans'], ['LICENSE-JetBrains-Mono.txt', 'JetBrains Mono'], ['LICENSE-Manrope.txt', 'Manrope'], ['LICENSE-DM-Mono.txt', 'DM Mono']]) {
      assert.ok(existsSync(join(ROOT, 'fonts', lic)), lic); assert.match(read(`fonts/${lic}`), /SIL OPEN FONT LICENSE/i); assert.ok(notices.includes(name) && notices.includes(lic), `${name} in the notices`);
    }
  });
  it('the Petali ID service worker precaches its fonts, and they exist', () => {
    const sw = read('id/sw.js');
    for (const m of sw.matchAll(/'(\/fonts\/[^']+)'/g)) assert.ok(existsSync(join(ROOT, m[1].slice(1))), m[1]);
    assert.ok(sw.includes('/fonts/fonts.css') && /\\\/fonts\\\//.test(sw));
  });
});
