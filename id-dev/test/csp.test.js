// 1.7.0 O2: the Content-Security-Policy of the marketing website (and Petali ID). The shipped pages are read RAW here (no helper that puts assets back inline).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
const toml = read('netlify.toml');
const block = toml.split('[[headers]]').find((b) => /for = "\/\*"/.test(b)) || '';
const csp = (/Content-Security-Policy = "([^"]+)"/.exec(block) || [])[1] || '';
const dir = (name) => (new RegExp(`(?:^|; )${name} ([^;]*)`).exec(csp) || [])[1];
const PAGES = ['index.html', 'feedback.html', 'support.html', 'privacy.html', 'terms.html', 'id/index.html'];

describe('CSP: the policy', () => {
  it('is set once, for the whole site, and no other header block sets another policy', () => {
    assert.ok(csp, 'a policy exists for /*');
    assert.equal((toml.match(/Content-Security-Policy\s*=/g) || []).length, 1);
  });
  it('allows no unsafe-inline, no unsafe-eval, no wildcard, no http: and no remote host at all', () => {
    assert.ok(!/unsafe-inline|unsafe-eval|unsafe-hashes|\*|http:|https:/.test(csp), csp);
    assert.ok(!/nonce-|sha(256|384|512)-/.test(csp), 'nothing needs a hash or a nonce');
  });
  it('defines every resource type explicitly', () => {
    assert.equal(dir('default-src'), "'none'"); assert.equal(dir('script-src'), "'self'"); assert.equal(dir('style-src'), "'self'"); assert.equal(dir('font-src'), "'self'");
    assert.equal(dir('img-src'), "'self' data:"); assert.equal(dir('connect-src'), "'self'"); assert.equal(dir('manifest-src'), "'self'"); assert.equal(dir('worker-src'), "'self'");
    assert.equal(dir('form-action'), "'self'"); assert.equal(dir('frame-ancestors'), "'none'"); assert.equal(dir('base-uri'), "'none'"); assert.equal(dir('object-src'), "'none'");
  });
});

describe('CSP: every page fits the policy', () => {
  for (const f of PAGES) {
    const html = read(f);
    it(`${f}: no inline script, no inline style block, no style attribute, no event handler attribute, no javascript: URL`, () => {
      assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), 'inline <script>');
      assert.ok(!/<style[\s>]/i.test(html), 'inline <style>');
      assert.ok(!/\sstyle\s*=/i.test(html), 'style attribute');
      assert.ok(!/\son[a-z]+\s*=/i.test(html), 'event handler attribute');
      assert.ok(!/javascript:/i.test(html));
    });
    it(`${f}: every script, stylesheet, image and font it loads is a file of this site (and the file exists)`, () => {
      for (const m of html.matchAll(/<(?:script|link|img|source)\b[^>]*?\s(?:src|href)="([^"]+)"/gi)) {
        const u = m[1]; if (/rel="(canonical|alternate)"/.test(m[0])) continue;
        if (u.startsWith('data:')) continue;
        assert.ok(u.startsWith('/') || !/^[a-z]+:/i.test(u), `${f}: external resource ${u}`);
        if (/^https?:\/\/petali\.netlify\.app/.test(u)) continue;
        const p = u.split('?')[0].split('#')[0]; const file = p.startsWith('/') ? p.slice(1) : p;
        assert.ok(existsSync(join(ROOT, file)), `${f}: ${u} does not exist`);
      }
      assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(html));
    });
  }
  it('the stylesheets and scripts of the pages contain no remote URL and no eval / Function / inline-style injection', () => {
    for (const f of readdirSync(join(ROOT, 'assets'))) {
      const t = read(`assets/${f}`).replace(/\/\*[\s\S]*?\*\//g, '');
      assert.ok(!/@import|url\(\s*['"]?https?:/i.test(t), `${f}: remote CSS`);
      if (f.endsWith('.js')) assert.ok(!/\beval\(|new Function\(|setAttribute\(\s*['"]style['"]|\.cssText|document\.write|style="/.test(t), `${f}: CSP-incompatible code`);
    }
  });
  it('the page scripts only reach the same origin (fetch targets are paths, not hosts)', () => {
    for (const f of ['assets/index.js', 'assets/feedback.js', 'support-page.js']) for (const m of read(f).matchAll(/fetch\(\s*([^)]+)\)/g)) assert.ok(!/https?:\/\//.test(m[1]), `${f}: ${m[0]}`);
  });
});
