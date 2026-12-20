// Petali ID (web) theme: contrast of the text/surface pairs is computed from the stylesheet's own tokens, so a token edit that breaks readability fails here.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const css = readFileSync(join(ROOT, 'id/css/app.css'), 'utf8');

function block(start) { const i = css.indexOf(start); assert.ok(i >= 0, `${start} block missing`); return css.slice(i, css.indexOf('}', i)); }
function tokens(blockText) { const out = {}; for (const m of blockText.matchAll(/--([a-z-]+):([^;}]+)/g)) out[m[1]] = m[2].trim(); return out; }
const DAY = tokens(block(':root{')); const NIGHT = { ...DAY, ...tokens(block('html.night{')) };
const hex = (h) => { let x = h.replace('#', ''); if (x.length === 3) x = [...x].map((c) => c + c).join(''); return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16)); };
const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const T = (theme, name) => { const v = theme[name]; assert.ok(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v), `${name} = ${v}`); return hex(v); };

describe('Petali ID web: readable in day and night', () => {
  for (const [label, th] of [['day', DAY], ['night', NIGHT]]) {
    it(`${label}: text roles reach 4.5:1 on the opaque panel surface`, () => {
      const panel = T(th, 'panel');
      for (const role of ['ink', 'muted', 'accent-ink', 'crit-text']) assert.ok(ratio(T(th, role), panel) >= 4.5, `${role} on panel: ${ratio(T(th, role), panel).toFixed(2)}`);
    });
    it(`${label}: selected pills / tabs (primary) and solid danger buttons keep readable text`, () => {
      assert.ok(ratio(T(th, 'primary-ink'), T(th, 'primary')) >= 4.5, `primary-ink on primary: ${ratio(T(th, 'primary-ink'), T(th, 'primary')).toFixed(2)}`);
      assert.ok(ratio(T(th, 'on-crit'), T(th, 'crit-text')) >= 4.5, `on-crit on crit-text: ${ratio(T(th, 'on-crit'), T(th, 'crit-text')).toFixed(2)}`);
    });
  }
  it('the shared desktop palette is untouched (the added text roles sit beside it)', () => {
    assert.equal(DAY.muted, '#55706a'); assert.equal(DAY.crit, '#d04a45'); assert.equal(NIGHT.muted, '#a9bdb7'); assert.equal(NIGHT.crit, '#ef6f6a');
  });
  it('selected segmented buttons and tabs use the primary pair, not accent + white (3.4:1 in day)', () => {
    assert.match(css, /\.seg-b\[aria-pressed=true\]\{background:var\(--primary\);border-color:var\(--primary\);color:var\(--primary-ink\)\}/);
    assert.match(css, /\.tab\[aria-current=page\]\{background:var\(--primary\);border-color:var\(--primary\);color:var\(--primary-ink\)\}/);
    assert.ok(!/var\(--on-accent\)/.test(css.replace(/--on-accent:[^;}]*/g, '')), 'no rule pairs a fill with --on-accent any more');
  });
  it('error and danger TEXT uses --crit-text; --crit stays for fills, tints and borders', () => {
    for (const sel of ['\\.tone-crit', '\\.btn-danger-o', '\\.form-error', '\\.g-error']) assert.match(css, new RegExp(`${sel}\\{[^}]*color:var\\(--crit-text\\)`), sel);
    assert.match(css, /\.btn-danger\{background:var\(--crit-text\);border-color:var\(--crit-text\);color:var\(--on-crit\)\}/);
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (/(^|;)color:var\(--crit\)/.test(m[2])) assert.fail(`text still uses --crit: ${m[1].trim()}`);
  });
  it('a hidden banner / error element is really hidden (.banner is display:flex)', () => {
    assert.match(css, /\.banner\[hidden\],\.form-error\[hidden\]\{display:none\}/);
  });
  it('the account deletion card has no hard-coded colours', () => {
    const src = readFileSync(join(ROOT, 'id/js/views-more.js'), 'utf8'); const card = src.slice(src.indexOf('function deletionCard'), src.indexOf('function installCardLite'));
    assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(/i.test(card));
  });
});
