// Terms of Use and Privacy Policy layout (1.7.0 final): one number per section, generated from the order of the sections; a consistent footer.
import './helpers/inline-assets.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';
import { buildAll, mdToHtml, sections } from '../../tools/build-legal.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pages = { 'privacy.html': 'privacy', 'terms.html': 'terms' };
const doc = (f) => new JSDOM(readFileSync(join(ROOT, f), 'utf8')).window.document;

for (const f of Object.keys(pages)) {
  test(`${f}: the contents list and the headings carry the SAME single number, in order, with no duplicate`, () => {
    const d = doc(f);
    const toc = [...d.querySelectorAll('.toc li a')]; const heads = [...d.querySelectorAll('article h2')];
    assert.ok(toc.length >= 10); assert.equal(toc.length, heads.length, 'every section is in the list');
    toc.forEach((a, i) => {
      const n = a.querySelector('.sec-num').textContent; const h = heads[i];
      assert.equal(n, `${i + 1}.`, 'numbers run 1..N');
      assert.equal(h.querySelector('.sec-num').textContent, `${i + 1}.`, 'the heading has the same number');
      assert.equal(a.getAttribute('href'), `#${h.id}`, 'the list entry points at its own section');
      assert.doesNotMatch(a.textContent, /^\s*\d+\.\s*\d+\./, 'no "1. 1."'); assert.doesNotMatch(h.textContent, /^\s*\d+\.\s*\d+\./);
      assert.doesNotMatch(a.textContent.replace(/^\s*\d+\.\s*/, ''), /^\d+[.)]\s/, 'no second number in the text');
      assert.equal(h.querySelectorAll('.sec-num').length, 1);
    });
    assert.equal(d.querySelectorAll('.toc ol').length, 1); assert.equal(getComputedListStyle(d), true);
  });
  test(`${f}: the footer is one structured block with the legal links and the copyright line`, () => {
    const d = doc(f); const foot = d.querySelector('footer'); assert.ok(foot);
    assert.equal(d.querySelectorAll('footer').length, 1);
    const links = [...foot.querySelectorAll('nav a')].map((a) => a.getAttribute('href')); assert.deepEqual(links, ['/privacy', '/terms', '/feedback', '/support']);
    assert.equal(foot.querySelectorAll('nav[aria-label]').length, 1); assert.match(foot.querySelector('p').textContent, /© 2026 Milan Fridrich/);
    assert.equal(foot.querySelectorAll('a[aria-current="page"]').length, 1); assert.equal(foot.querySelector('a[aria-current="page"]').getAttribute('href'), `/${pages[f]}`);
    assert.ok(!foot.querySelector('br'), 'no manual line breaks');
  });
  test(`${f}: is up to date with the generator`, () => assert.equal(readFileSync(join(ROOT, f), 'utf8'), buildAll()[f]));
}
function getComputedListStyle(d) { return /\.toc ol\{[^}]*list-style:none/.test(readFileSync(join(ROOT, 'assets', 'legal.css'), 'utf8')); }

test('both documents use the same footer and numbering CSS (consistent behaviour)', () => {
  const css = (f) => readFileSync(join(ROOT, 'assets', 'legal.css'), 'utf8'); const grab = (c, re) => (re.exec(c) || [])[0];
  for (const re of [/\.sec-num\{[^}]*\}/, /footer \.foot-in\{[^}]*\}/, /footer a\{[^}]*\}/]) { assert.equal(grab(css('privacy.html'), re), grab(css('terms.html'), re)); assert.ok(grab(css('privacy.html'), re)); }
  const last = css('privacy.html').match(/footer\{[^}]*\}/g).filter((r) => !/display:none/.test(r)).pop(); assert.match(last, /var\(--sans\)/); assert.doesNotMatch(last, /var\(--mono\)|text-align:center/, 'the effective footer rule no longer uses the monospace face');
});

test('numbering is generated from the ORDER of the sections: typed numbers are ignored, adding / removing / moving a section renumbers everything', () => {
  const run = (md) => sections(mdToHtml(md));
  const three = run('# T\n\nintro\n\n## 1. First\n\na\n\n## 2. Second\n\nb\n\n## 3. Third\n\nc\n');
  assert.deepEqual(three.toc.map((t) => [t.n, t.text]), [[1, 'First'], [2, 'Second'], [3, 'Third']]);
  const removed = run('# T\n\nintro\n\n## 1. First\n\na\n\n## 3. Third\n\nc\n');                 // "Second" deleted, the typed "3." left behind
  assert.deepEqual(removed.toc.map((t) => [t.n, t.text]), [[1, 'First'], [2, 'Third']]);
  const added = run('# T\n\nintro\n\n## 1. First\n\na\n\n## New\n\nx\n\n## 2. Second\n\nb\n');   // a section without any typed number
  assert.deepEqual(added.toc.map((t) => [t.n, t.text]), [[1, 'First'], [2, 'New'], [3, 'Second']]);
  assert.equal((three.cards.match(/class="sec-num"/g) || []).length, 3); assert.doesNotMatch(removed.cards, /3\.<\/span>/);
  const moved = run('# T\n\nintro\n\n## 2. Second\n\nb\n\n## 1. First\n\na\n'); assert.deepEqual(moved.toc.map((t) => [t.n, t.text]), [[1, 'Second'], [2, 'First']]);
});
