import './helpers/inline-assets.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, describe, it } from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';

// Petali 1.7.0 Phase 3: the marketing page and its live demo. The page is executed in jsdom (scripts on) and driven like a visitor would.
// What this proves: the demo still works, "Long-term trends" is gone and replaced by Statistics, links and anchors are kept, basic accessibility rules hold.
// What it cannot prove: real layout, responsive rendering and visual identity (a real browser / manual review is needed).
const HTML = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');

const opened = [];
after(() => { for (const w of opened) w.close(); });   // the page has a clock timer: close every window so the test process can end
function load() {
  const errors = [];
  const vc = new VirtualConsole(); vc.on('jsdomError', (e) => errors.push(e.message)); vc.on('error', (e) => errors.push(String(e)));
  const dom = new JSDOM(HTML, { url: 'https://petali.netlify.app/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) { w.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }; w.matchMedia = w.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })); } });
  opened.push(dom.window);
  return { dom, d: dom.window.document, w: dom.window, errors };
}
const click = (w, el) => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
const slide = (w, d, v) => { const s = d.getElementById('loadSlider'); s.value = String(v); s.dispatchEvent(new w.Event('input', { bubbles: true })); };

describe('marketing page 1.7.0', () => {
  it('runs without script errors', () => { const { errors } = load(); assert.deepEqual(errors, []); });

  it('Long-term trends is gone everywhere; Statistics replaced it', () => {
    assert.ok(!/long-term trends/i.test(HTML)); assert.ok(!/trendsToggle|trendsPanel|trendsCard|renderTrends|recordTrendSample/.test(HTML));
    const { d } = load();
    assert.ok(d.getElementById('statsToggle')); assert.equal(d.getElementById('statsToggle').textContent.trim(), 'Statistics');
    assert.ok(d.querySelector('#statistics h2')); assert.ok(d.getElementById('insights'), 'the old #insights link target still exists');
    const nav = [...d.querySelectorAll('#navLinks a')].map((a) => [a.getAttribute('href'), a.textContent.trim()]);
    assert.ok(nav.some(([h, t]) => h === '#statistics' && t === 'Statistics')); assert.ok(!nav.some(([, t]) => /insights/i.test(t)));
  });

  it('the Statistics demo mirrors the app: Overview / Apps / Hardware, Today / 7 days / 30 days, and says its data is made up', () => {
    const { d, w } = load(); const toggle = d.getElementById('statsToggle'); const panel = d.getElementById('statsPanel');
    assert.ok(!panel.classList.contains('open')); click(w, toggle); assert.ok(panel.classList.contains('open')); assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.deepEqual([...d.querySelectorAll('#statsDemo [data-tab]')].map((b) => b.textContent), ['Overview', 'Apps', 'Hardware']);
    assert.deepEqual([...d.querySelectorAll('#statsDemo [data-range]')].map((b) => b.textContent), ['Today', '7 days', '30 days']);
    assert.match(d.querySelector('#statsDemo .sd-note').textContent, /Demo data made up/);
    assert.match(d.getElementById('statsBody').textContent, /24 h 40 min/);
    click(w, d.querySelector('[data-range="30d"]')); assert.match(d.getElementById('statsBody').textContent, /98 h/); assert.equal(d.querySelector('[data-range="30d"]').getAttribute('aria-pressed'), 'true'); assert.equal(d.querySelector('[data-range="7d"]').getAttribute('aria-pressed'), 'false');
    click(w, d.querySelector('[data-tab="apps"]')); assert.match(d.getElementById('statsBody').textContent, /Visual Studio Code/); assert.equal(d.querySelector('[data-tab="apps"]').getAttribute('aria-selected'), 'true');
    click(w, d.querySelector('[data-tab="hardware"]')); assert.match(d.getElementById('statsBody').textContent, /CPU temperature/);
    click(w, toggle); assert.ok(!panel.classList.contains('open'));
  });

  it('the Hardware "latest" values follow the demo slider, and never show NaN or undefined', () => {
    const { d, w } = load(); click(w, d.getElementById('statsToggle')); click(w, d.querySelector('[data-tab="hardware"]'));
    slide(w, d, 90); const hi = d.getElementById('statsBody').textContent; slide(w, d, 5); const lo = d.getElementById('statsBody').textContent;
    assert.notEqual(hi, lo); for (const t of [hi, lo]) assert.ok(!/NaN|undefined|null/.test(t));
    for (const tab of ['overview', 'apps', 'hardware']) for (const r of ['today', '7d', '30d']) { click(w, d.querySelector(`[data-tab="${tab}"]`)); click(w, d.querySelector(`[data-range="${r}"]`)); const t = d.getElementById('statsBody').textContent; assert.ok(t.length > 20 && !/NaN|undefined/.test(t), `${tab}/${r}`); }
  });

  it('the rest of the demo still works: slider changes the plant state, day/night, advanced metrics, species', () => {
    const { d, w, errors } = load();
    const before = d.getElementById('statusLabel').textContent; slide(w, d, 95); assert.notEqual(d.getElementById('statusLabel').textContent, before); assert.ok(Number(d.getElementById('statCpu').textContent) > 50);
    slide(w, d, 5); assert.equal(d.getElementById('statusLabel').textContent, before);
    const stage = d.getElementById('stage'); const night = stage.classList.contains('night'); click(w, d.getElementById('dayNightToggle')); assert.notEqual(stage.classList.contains('night'), night);
    click(w, d.getElementById('advToggle')); assert.ok(d.getElementById('advPanel').classList.contains('open'));
    assert.ok(d.querySelectorAll('#speciesRow > *').length >= 5); assert.deepEqual(errors, []);
  });

  it('keeps every existing link: downloads, account, legal, support, feedback', () => {
    const { d } = load(); const hrefs = [...d.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    for (const h of ['https://github.com/milanfridrich3/petali/releases/latest/download/Petali_Setup.exe', 'https://github.com/milanfridrich3/petali/releases/latest/download/Petali_Setup_Lite.exe', '/id/', '/privacy', '/terms', '/support', 'feedback.html', '#demo', '#download', '#metrics', '#plants', '#how-it-works']) assert.ok(hrefs.includes(h), h);
    for (const h of hrefs.filter((x) => x.startsWith('#') && x.length > 1)) assert.ok(d.getElementById(h.slice(1)), `anchor ${h}`);
  });

  it('the feature text matches what exists: widgets, statistics and updates; nothing about unreleased things', () => {
    const { d } = load(); const text = d.body.textContent;
    for (const w of ['PC usage', 'Battery', 'Network', 'Active apps', 'Device health']) assert.ok(text.includes(w), w);
    assert.ok(!/Zone A|Zone B/.test(text), 'the old two-zone description is gone');
    // 1.7.0: Alex (the assistant) and Petali Family are released and are described in the "ecosystem" section (tested below). Still never advertised: a vendor name,
    // machine learning, or anything that would copy the screen to the cloud.
    assert.ok(!/Resend|Cloudflare|machine learning|cloud backup of your screen|screenshots? of your/i.test(text), 'no unimplemented or unreleased features are advertised');
    assert.match(text, /asks before downloading or installing/);
  });

  it('the Account, Family, Alex and Updates section is present, linked from the menu, and stays honest about limits', () => {
    const { d } = load(); const sec = d.getElementById('ecosystem'); assert.ok(sec, 'section #ecosystem');
    assert.ok([...d.querySelectorAll('nav a')].some((a) => a.getAttribute('href') === '#ecosystem'), 'linked from the navigation');
    const t = sec.textContent.replace(/\s+/g, ' ');
    for (const w of ['Petali ID', 'Petali Family', 'Alex', 'Updates', 'optional']) assert.ok(t.includes(w), w);
    assert.match(t, /up to 6 people/); assert.match(t, /parent approves/); assert.match(t, /not a tamper-proof lock/);
    assert.match(t, /never closes programs or deletes anything/); assert.match(t, /permission inside the Petali window before changing anything/);
    assert.match(t, /daily allowance/); assert.match(t, /only after you click/); assert.match(t, /Versions before 1\.7\.0 have no updater/);
    assert.ok(!/\bblocks? (the )?(internet|websites?|apps?)\b|spy|monitors? (your|their) (screen|keystrokes)|unbreakable|guarantee/i.test(t), 'no overstated promise');
    assert.notEqual(d.querySelector('.greeting .name').textContent.trim(), 'Alex', 'the demo visitor is not called Alex: that is the assistant');
    assert.equal(sec.querySelectorAll('[style], script, a[href^="http"]').length, 0, 'no inline style or script, no external link (CSP: nothing inline)');
  });

  it('accessibility basics: language, viewport, alt text, named controls, tab roles, no remote scripts', () => {
    const { d } = load();
    assert.equal(d.documentElement.getAttribute('lang'), 'en'); assert.match(d.querySelector('meta[name="viewport"]').getAttribute('content'), /width=device-width/);
    for (const img of d.querySelectorAll('img')) assert.ok(img.hasAttribute('alt'), img.outerHTML.slice(0, 80));
    for (const b of d.querySelectorAll('button')) assert.ok((b.textContent.trim() || b.getAttribute('aria-label')), `button without a name: ${b.outerHTML.slice(0, 100)}`);
    assert.ok(d.querySelector('[role="tablist"]')); assert.equal(d.querySelectorAll('#statsDemo [role="tab"]').length, 3);
    for (const s of d.querySelectorAll('script[src]')) assert.ok(!/^https?:/.test(s.getAttribute('src')), 'no remote scripts');
    assert.ok(/@media[^{]*max-width/.test(HTML), 'responsive rules exist');
  });
});
