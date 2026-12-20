// Petali Newsletter on the website: the public unsubscribe page and the switch in the settings.
import { JSDOM } from 'jsdom';
import { IDBFactory } from 'fake-indexeddb';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', { url: 'https://petali.example/id/unsubscribe?token=nlu_x' });
for (const k of ['window', 'document', 'history', 'location', 'Element', 'HTMLElement', 'Node']) Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
globalThis.indexedDB = new IDBFactory();
const { ApiError } = await import('../../id/js/api.js');
const { unsubscribeView } = await import('../../id/js/views-auth.js');
const { newsletterCard } = await import('../../id/js/views-more.js');
const { matchRoute } = await import('../../id/js/router.js');
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const txt = (el) => el.textContent.replace(/\s+/g, ' ').trim();

describe('/id/unsubscribe (public, no sign-in)', () => {
  it('is a public route that works with or without a session', () => { const r = matchRoute('/id/unsubscribe'); assert.equal(r.name, 'unsubscribe'); assert.equal(r.public, true); });
  it('posts the token WITHOUT credentials, removes it from the address bar and says the person is unsubscribed', async () => {
    const calls = []; const ctx = { api: { post: async (path, body, opts) => { calls.push([path, body, opts]); return { unsubscribed: true }; } } };
    const v = unsubscribeView(ctx, { search: new URLSearchParams('token=nlu_abc.def') }); await tick(5);
    assert.deepEqual(calls, [['/v1/newsletter/unsubscribe', { token: 'nlu_abc.def' }, { auth: false }]]);
    assert.match(txt(v.el), /You are unsubscribed/); assert.ok(!dom.window.location.search.includes('token'), 'the token is not left in the address bar'); assert.ok(v.el.querySelector('a[href="/id/settings"]'));
  });
  it('an invalid link, a missing token and an unreachable server are each explained, and nothing claims success', async () => {
    const bad = unsubscribeView({ api: { post: async () => { throw new ApiError('no', { status: 400, code: 'unsubscribe_invalid' }); } } }, { search: new URLSearchParams('token=zzz') }); await tick(5);
    assert.match(txt(bad.el), /not valid/); assert.ok(!/You are unsubscribed/.test(txt(bad.el)));
    const none = unsubscribeView({ api: { post: async () => { throw new Error('must not be called'); } } }, { search: new URLSearchParams('') }); await tick(5); assert.match(txt(none.el), /incomplete/);
    let n = 0; const down = unsubscribeView({ api: { post: async () => { n += 1; if (n === 1) throw new ApiError('x', { status: 0 }); return { unsubscribed: true }; } } }, { search: new URLSearchParams('token=nlu_a.b') }); await tick(5);
    assert.match(txt(down.el), /Nothing was changed/); down.el.querySelector('button').click(); await tick(5); assert.match(txt(down.el), /You are unsubscribed/);
  });
});

describe('newsletter switch in the settings', () => {
  const mk = (put) => { const extra = { newsletter: { subscribed: false, subscribedAt: null, unsubscribedAt: null, currentConsentTextVersion: '2026-12-1' } }; const msgs = []; return { extra, msgs, el: newsletterCard({ api: { put } }, extra, (t, bad) => msgs.push([t, !!bad])) }; };
  it('starts unticked for someone who never chose, and sends the wording version with the choice', async () => {
    const calls = []; const m = mk(async (p, b) => { calls.push([p, b]); return { subscribed: b.subscribed, subscribedAt: '2026-12-11T10:00:00.000Z', unsubscribedAt: null }; });
    const box = m.el.querySelector('#newsletter-sub'); assert.equal(box.checked, false);
    box.checked = true; box.dispatchEvent(new dom.window.Event('change')); await tick(5);
    assert.deepEqual(calls, [['/v1/newsletter', { subscribed: true, consentTextVersion: '2026-12-1' }]]); assert.match(m.msgs.at(-1)[0], /subscribed/); assert.match(txt(m.el), /unsubscribe link/);
    box.checked = false; box.dispatchEvent(new dom.window.Event('change')); await tick(5); assert.equal(calls.at(-1)[1].subscribed, false); assert.match(m.msgs.at(-1)[0], /No more newsletters/);
  });
  it('a failed save puts the switch back and says so; no card without the server state', async () => {
    const m = mk(async () => { throw new ApiError('Server said no.', { status: 500, code: 'x' }); }); const box = m.el.querySelector('#newsletter-sub');
    box.checked = true; box.dispatchEvent(new dom.window.Event('change')); await tick(5); assert.equal(box.checked, false); assert.deepEqual(m.msgs.at(-1), ['Server said no.', true]);
    assert.equal(newsletterCard({}, { newsletter: null }, () => {}).querySelector('input'), null);
  });
});
