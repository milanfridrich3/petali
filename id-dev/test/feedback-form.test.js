// 1.7.0 feedback system: the feedback page (website, and opened by the Windows app as ?from=desktop) posts to the Petali Cloud, not to a third-party form service, and no private
// mailbox appears in any page or script that is shipped to a browser.
import './helpers/inline-assets.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SITE = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(SITE, ...p), 'utf8');
const listFiles = (dir, out = []) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (['node_modules', '.git', 'cloud', 'id-dev', 'tools', 'legal'].includes(e.name)) continue; const f = path.join(dir, e.name); e.isDirectory() ? listFiles(f, out) : out.push(f); } return out; };

test('feedback.html posts JSON to the same-origin backend endpoint and no longer uses FormSubmit', () => {
  const html = read('feedback.html');
  assert.ok(!/formsubmit/i.test(html));
  assert.match(html, /const FEEDBACK_ENDPOINT = '\/id\/api\/v1\/feedback'/);
  assert.match(html, /'Content-Type': 'application\/json'/);
  assert.ok(!/_honey|_captcha|_template|_subject/.test(html), 'FormSubmit control fields are gone');
});

test('the form sends exactly what the backend schema accepts, including the spam-protection fields', () => {
  const html = read('feedback.html');
  for (const k of ['type:', 'message:', 'source:', 'website:', 'elapsedMs:']) assert.ok(html.includes(k), k);
  assert.match(html, /name="website"[^>]*class="hp"[^>]*tabindex="-1"[^>]*aria-hidden="true"/);
  for (const v of ['bug', 'idea', 'other']) assert.ok(html.includes(`value="${v}"`), v);
  assert.match(html, /name="message" minlength="10" maxlength="4000"/);
  assert.match(html, /type="email" id="email" name="email" maxlength="254"/);
});

test('failures keep the text in the form and name the public support address', () => {
  const html = read('feedback.html');
  assert.ok(html.includes("const SUPPORT_ADDRESS = 'support@alex.lives-in-the.cloud'"));
  assert.match(html, /Your text is still here/);
  assert.ok(!/form\.reset\(\)/.test(html));
});

test('the Windows app opens the website feedback page as ?from=desktop (it ships no copy of its own)', () => {
  assert.ok(!fs.existsSync(path.join(SITE, '..', 'app', 'feedback.html')));
  assert.match(fs.readFileSync(path.join(SITE, '..', 'app', 'renderer', 'app.js'), 'utf8'), /FEEDBACK_URL='https:\/\/petali\.netlify\.app\/feedback\.html\?from=desktop'/);
});

test('no browser-facing file contains a private mailbox or a third-party form endpoint', () => {
  const files = listFiles(SITE).filter((f) => /\.(html|js|json|webmanifest|css)$/.test(f));
  assert.ok(files.length > 10);
  const addresses = new Set();
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    assert.ok(!/formsubmit\.co/i.test(text), `${f}: third-party form endpoint`);
    assert.ok(!/gmail\.com|googlegroups\.com/i.test(text), `${f}: private or retired address`);
    for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g)) addresses.add(m[0].toLowerCase());
  }
  const allowed = new Set(['support@alex.lives-in-the.cloud', 'noreply@alex.lives-in-the.cloud']);
  for (const a of addresses) if (!allowed.has(a) && !/@(example|your-domain|localhost)/.test(a) && !/^(you|name|user)@/.test(a)) assert.fail(`unexpected address in a shipped file: ${a}`);
});
