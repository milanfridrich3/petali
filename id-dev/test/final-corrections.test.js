// Petali 1.7.0 final corrections, web side: child account notice in the registration wizard, email two-factor code step at sign-in, expired confirmation link
// asking for a new one without signing in, two-factor and parental approval cards in settings, and the website's copy of the shared registration module.
import './helpers/inline-assets.js';
import { JSDOM } from 'jsdom';
import { IDBFactory } from 'fake-indexeddb';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import vm from 'node:vm';

const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', { url: 'https://petali.example/id/' });
for (const k of ['window', 'document', 'history', 'location', 'Element', 'HTMLElement', 'Node']) Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
globalThis.indexedDB = new IDBFactory();
new vm.Script(readFileSync(new URL('../../id/vendor/registration-flow.js', import.meta.url), 'utf8')).runInThisContext();
const { ApiError } = await import('../../id/js/api.js');
const { authView, verifyView } = await import('../../id/js/views-auth.js');
const { settingsView } = await import('../../id/js/views-more.js');
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const txt = (el) => el.textContent.replace(/\s+/g, ' ').trim();
const setVal = (el, v) => { el.value = v; el.dispatchEvent(new dom.window.Event('input', { bubbles: true })); el.dispatchEvent(new dom.window.Event('change', { bubbles: true })); };
const ROOT = new URL('../..', import.meta.url).pathname;

describe('child accounts on the website', () => {
  const mk = (register) => ({ session: { state: () => ({}), register, login: async () => ({}) } });
  const walk = async (dob) => {
    const calls = []; const v = authView(mk(async (...a) => { calls.push(a); return { emailVerification: { sent: true } }; }), { mode: 'register', next: '/id' });
    setVal(v.el.querySelector('#email'), 'kid@example.com'); setVal(v.el.querySelector('#password'), 'abc1234!'); setVal(v.el.querySelector('#passwordRepeat'), 'abc1234!');
    v.el.querySelector('form').dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true })); await tick(5);
    return { v, calls, dob };
  };
  it('the date of birth shows the account type under the date and on the confirmation step; the button names a child account; the draft survives going back', async () => {
    const { v, calls } = await walk('2018-05-05');
    assert.match(txt(v.el), /Step 2 of 3/); setVal(v.el.querySelector('#dateOfBirth'), '2018-05-05'); assert.match(txt(v.el.querySelector('#type-note')), /Child account/); assert.match(txt(v.el.querySelector('#type-note')), /parent or guardian/);
    v.el.querySelector('form').dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true })); await tick(5);
    assert.match(txt(v.el), /Step 3 of 3/); assert.match(txt(v.el), /Account typeChild account/); assert.match(v.el.querySelector('#wz-next').textContent, /Create child account/);
    v.el.querySelector('#wz-back').click(); await tick(5); assert.equal(v.el.querySelector('#dateOfBirth').value, '2018-05-05', 'nothing typed is lost');
    v.el.querySelector('form').dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true })); await tick(5);
    const terms = v.el.querySelector('#termsAccepted'); terms.checked = true; terms.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    assert.equal(v.el.querySelector('#newsletter').checked, false, 'the newsletter box stays unticked');
    v.el.querySelector('form').dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true })); await tick(10);
    assert.equal(calls.length, 1); assert.equal(calls[0][3], '2018-05-05', 'the date reaches the server, which classifies the account'); assert.equal(calls[0][4], undefined, 'no newsletter consent unless ticked');
  });
  it('an adult sees no child notice and the normal button', async () => {
    const { v } = await walk('1990-05-01'); setVal(v.el.querySelector('#dateOfBirth'), '1990-05-01'); assert.equal(txt(v.el.querySelector('#type-note')), '');
    v.el.querySelector('form').dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true })); await tick(5); assert.match(v.el.querySelector('#wz-next').textContent, /^Create account$/);
  });
  it('the website serves the same registration module as the app (account type included)', () => {
    assert.ok(readFileSync(`${ROOT}id/vendor/registration-flow.js`, 'utf8').includes(readFileSync(`${ROOT}../app/renderer/registration-flow.js`, 'utf8').trim()), 'the generated copy contains the desktop source unchanged');
    assert.equal(globalThis.PetaliRegistrationFlow.accountTypeFor('2018-05-05', '2026-12-14'), 'child');
  });
});

describe('email two-factor sign-in on the website', () => {
  const ctxFor = (login, extra = {}) => ({ session: { state: () => ({}), login, ...extra } });
  it('after the password the code step appears (no session yet); a wrong code is explained; the right one signs in', async () => {
    let coded = null; const v = authView(ctxFor(async () => ({ twoFactorRequired: true, challenge: { challengeId: 'c1', codeSent: true } }), {
      loginCode: async (id, code) => { coded = [id, code]; if (code !== '123456') throw new ApiError('bad', { status: 401, code: 'code_invalid' }); },
      loginCodeResend: async () => ({ challengeId: 'c1', codeSent: true }),
    }), { mode: 'login', next: '/id' });
    setVal(v.el.querySelector('#email'), 'a@example.com'); setVal(v.el.querySelector('#password'), 'pw-123456');
    v.el.querySelector('form').dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true })); await tick(10);
    assert.ok(v.el.querySelector('#tf-code'), 'the code field is shown'); assert.equal(v.el.querySelector('#tf-code').getAttribute('autocomplete'), 'one-time-code'); assert.equal(v.el.querySelector('#password').value, '', 'the password is cleared');
    const form = v.el.querySelector('.tf-step form'); setVal(v.el.querySelector('#tf-code'), '000000'); form.dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true })); await tick(10);
    assert.match(txt(v.el), /not right/); setVal(v.el.querySelector('#tf-code'), '123456'); form.dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true })); await tick(10);
    assert.deepEqual(coded, ['c1', '123456']);
  });
  it('when the code could not be sent the person is told to use a recovery code or send it again', async () => {
    const v = authView(ctxFor(async () => ({ twoFactorRequired: true, challenge: { challengeId: 'c1', codeSent: false, reason: 'not_configured' } })), { mode: 'login', next: '/id' });
    setVal(v.el.querySelector('#email'), 'a@example.com'); setVal(v.el.querySelector('#password'), 'pw-123456'); v.el.querySelector('form').dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true })); await tick(10);
    assert.match(txt(v.el), /cannot send email/); assert.match(txt(v.el), /recovery codes/);
  });
  it('the api layer sets no session when only the password step happened, and posts the code to the verify route', () => {
    const api = readFileSync(`${ROOT}id/js/api.js`, 'utf8');
    assert.match(api, /r && r\.twoFactorRequired \? r : setSession\(r\)/); assert.match(api, /\/v1\/web\/session\/login\/verify-code/);
  });
});

describe('expired confirmation link on the website', () => {
  it('signed out, an expired link can ask for a new one with the link as proof; the answer is neutral', async () => {
    const calls = []; const ctx = { session: { state: () => ({ status: 'anonymous' }) }, api: { post: async (p, b, o) => { calls.push([p, b, o]); if (p === '/v1/auth/verify-email') throw new ApiError('expired', { status: 400, code: 'verification_expired' }); return { requested: true }; }, get: async () => ({}) } };
    history.replaceState({}, '', `/id/verify?token=${'z'.repeat(40)}`); const v = verifyView(ctx, { search: new URLSearchParams(location.search) }); await tick(20);
    assert.match(txt(v.el), /link has expired/); const btn = [...v.el.querySelectorAll('button')].find((b) => /Send me a new link/.test(b.textContent)); assert.ok(btn); btn.click(); await tick(10);
    const c = calls.find((x) => x[0] === '/v1/auth/resend-verification-by-link'); assert.ok(c); assert.equal(c[1].token, 'z'.repeat(40)); assert.equal(c[2].auth, false); assert.match(txt(v.el), /If that link belonged to an account/);
  });
});

describe('settings: two-factor and parental approval', () => {
  const ctx = (user, routes) => ({ onlineNow: () => true, session: { state: () => ({ status: 'authenticated', user }), logout: async () => {} }, theme: { getSchedule: () => ({ from: '20:00', to: '07:00' }), hasCustomSchedule: () => false, getMode: () => 'auto', setMode() {}, onChange: () => () => {} }, language: 'en', installInfo: { isStandalone: () => true, canPrompt: () => false, onChange: () => () => {} }, cache: { wipeAll: async () => {} }, api: { forget() {}, get: async (p) => routes.get(p), post: async (p, b) => routes.post(p, b), patch: async () => ({}), put: async () => ({}), del: async () => ({}) } });
  const base = { '/v1/account/sessions': { sessions: [] }, '/v1/account/settings': { settings: { language: null, securityAlerts: true } }, '/v1/account/security-events?limit=20': { events: [] }, '/v1/newsletter': { status: 'unsubscribed', subscribed: false } };
  it('two-factor card: password first, then the emailed code, then recovery codes once; it is separate from the sign-in alert checkbox', async () => {
    const posts = []; const user = { email: 'a@example.com', emailVerified: true, hasPassword: true, petaliId: 'PTL-X', ageBand: 'adult' };
    const routes = { get: (p) => (p === '/v1/account' ? { user } : p === '/v1/account/two-factor' ? { enabled: false, recoveryCodesRemaining: 0, emailVerified: true } : p === '/v1/consent/children' ? { children: [] } : base[p] ?? {}), post: (p, b) => { posts.push([p, b]); return p.endsWith('/start') ? { challengeId: 'ch1', codeSent: true } : { enabled: true, recoveryCodes: ['WXYZ-2345', 'HJKM-6789'] }; } };
    const v = settingsView(ctx(user, routes)); await tick(60);
    assert.ok(v.el.querySelector('#tf-pw'), 'two-factor card with a password field'); assert.ok(v.el.querySelector('#sec-alerts'), 'the alert checkbox is its own control');
    setVal(v.el.querySelector('#tf-pw'), 'pw-123456'); [...v.el.querySelectorAll('button')].find((b) => b.textContent === 'Send code').click(); await tick(20);
    assert.deepEqual(posts[0], ['/v1/account/two-factor/start', { password: 'pw-123456' }]); setVal(v.el.querySelector('#tf-new'), '123456'); [...v.el.querySelectorAll('button')].find((b) => /Confirm and turn on/.test(b.textContent)).click(); await tick(20);
    assert.deepEqual(posts[1], ['/v1/account/two-factor/enable', { challengeId: 'ch1', code: '123456' }]); assert.match(txt(v.el), /WXYZ-2345/); assert.match(txt(v.el), /will not be shown again/);
  });
  it('a child account sees the parental approval card with a button for the code; an adult sees the approve form', async () => {
    const child = { email: 'k@example.com', emailVerified: true, hasPassword: true, petaliId: 'PTL-K', accountType: 'child', ageBand: 'child', consentRequired: true };
    const get = (u) => (p) => (p === '/v1/account' ? { user: u } : p === '/v1/account/two-factor' ? { enabled: false, recoveryCodesRemaining: 0, emailVerified: true } : p === '/v1/consent/status' ? { status: 'none', consentRequired: true } : p === '/v1/consent/children' ? { children: [{ petaliId: 'PTL-K', displayName: 'Kid', status: 'approved' }] } : base[p] ?? {});
    const kid = settingsView(ctx(child, { get: get(child), post: () => ({ code: 'ABCD-EFGH' }) })); await tick(60);
    assert.match(txt(kid.el), /Parental approval/); const b = [...kid.el.querySelectorAll('button')].find((x) => /Get an approval code/.test(x.textContent)); assert.ok(b); b.click(); await tick(20); assert.match(txt(kid.el), /ABCD-EFGH/);
    const adult = { email: 'p@example.com', emailVerified: true, hasPassword: true, petaliId: 'PTL-P', accountType: 'standard', ageBand: 'adult' };
    const par = settingsView(ctx(adult, { get: get(adult), post: () => ({}) })); await tick(60);
    assert.match(txt(par.el), /Approve a child account/); assert.ok(par.el.querySelector('#consent-in')); assert.match(txt(par.el), /Kid/); assert.ok([...par.el.querySelectorAll('button')].some((x) => /Withdraw/.test(x.textContent)));
  });
});
