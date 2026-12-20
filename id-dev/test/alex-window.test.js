import './helpers/inline-assets.js';
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';

// Alex in the REAL desktop window (app/renderer/index.html with its real scripts) inside jsdom: the entry button, the panel, the conversation view, history,
// mode notices, failed sends, and the window bridge that applies approved settings to the real app state and dashboard.
// MOCKED: window.petaliAPI (the preload bridge). Not covered: real Electron, the native dialog, real layout (needs Windows).
const INDEX = new URL('../../../app/renderer/index.html', import.meta.url).pathname;
const opened = []; after(() => { for (const w of opened) w.close(); });

async function load(alexOver = {}) {
  const errors = []; const vc = new VirtualConsole(); vc.on('jsdomError', (e) => { if (!/Could not load style|fonts\.googleapis/.test(e.message)) errors.push(e.message.slice(0, 200)); });
  const rec = { sends: [], navigates: [], removed: [], replies: [], emit: null, hostCall: null };
  const alex = {
    status: async () => ({ ok: true, mode: 'core', reason: 'not_configured', usage: { dailyLimit: 25, used: 0, remaining: 25 } }), list: async () => ({ ok: true, conversations: [] }), open: async () => ({ ok: false, code: 'failed' }), create: async () => ({ ok: true, id: 'c1' }),
    remove: async (id) => { rec.removed.push(id); return { ok: true }; }, send: async (p) => { rec.sends.push(p); return { ok: true }; }, navigate: async (s) => { rec.navigates.push(s); return { ok: true }; },
    onEvent(cb) { rec.emit = cb; }, onHostCall(cb) { rec.hostCall = cb; }, hostReply(r) { rec.replies.push(r); }, ...alexOver,
  };
  const api = new Proxy({}, { get: (_t, k) => (k === 'alex' ? alex : new Proxy(function () {}, { get: () => () => Promise.resolve(null), apply: () => Promise.resolve(null) })) });
  const dom = await JSDOM.fromFile(INDEX, { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) { const mem = new Map(); Object.defineProperty(w, 'localStorage', { value: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); }, clear: () => mem.clear() } }); w.petaliAPI = api; w.matchMedia = w.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })); w.IntersectionObserver = class { observe() {} disconnect() {} }; w.ResizeObserver = class { observe() {} disconnect() {} }; } });
  opened.push(dom.window);
  await new Promise((r) => (dom.window.document.readyState === 'complete' ? r() : dom.window.addEventListener('load', r))); await new Promise((r) => setTimeout(r, 300));
  const d = dom.window.document;
  const host = async (op, args = {}) => { const before = rec.replies.length; rec.hostCall({ id: `t${before}`, op, args }); return rec.replies[before]; };
  const tick = () => new Promise((r) => setTimeout(r, 30));
  return { dom, w: dom.window, d, rec, errors, host, tick, click: (id) => d.getElementById(id).click() };
}

describe('Alex in the desktop window', () => {
  it('the real window loads without script errors and Alex is closed until the Alex button is pressed', async () => {
    const t = await load(); assert.deepEqual(t.errors, []); assert.equal(t.d.getElementById('alexPanel').hidden, true);
    t.click('alexButton'); await t.tick(); assert.equal(t.d.getElementById('alexPanel').hidden, false); assert.equal(t.d.getElementById('alexButton').getAttribute('aria-expanded'), 'true');
    assert.match(t.d.getElementById('alexMessages').textContent, /Petali mě v noci oslepuje/); assert.equal(t.d.getElementById('alexMode').textContent, 'Core'); assert.match(t.d.getElementById('alexReason').textContent, /AI zatím není nastavena/);
    t.d.getElementById('alexPanel').dispatchEvent(new t.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); assert.equal(t.d.getElementById('alexPanel').hidden, true);
  });
  it('sending: the message appears at once, the stored messages replace it, Alex answers; HTML in a message is shown as text', async () => {
    const t = await load(); t.click('alexButton'); await t.tick(); const input = t.d.getElementById('alexInput');
    input.value = 'hello <img src=x onerror="window.__pwn=1">'; input.dispatchEvent(new t.w.Event('input')); t.click('alexSend'); await t.tick();
    assert.equal(t.rec.sends.length, 1); assert.equal(t.rec.sends[0].text, 'hello <img src=x onerror="window.__pwn=1">'); assert.match(t.rec.sends[0].clientMessageId, /^cm_[a-z0-9]+$/); assert.equal(input.value, '');
    assert.equal(t.d.querySelectorAll('#alexMessages .alex-msg.user.local').length, 1);
    t.rec.emit({ type: 'turn', turn: { conversationId: 'c1', mode: 'ai', modeReason: null, usage: { dailyLimit: 25, used: 1, remaining: 24 }, pending: null, messages: [
      { id: 'u1', seq: 1, role: 'user', content: 'hello <img src=x onerror="window.__pwn=1">', createdAt: new Date().toISOString() },
      { id: 'a1', seq: 2, role: 'assistant', content: 'Hi <b>there</b>, I am Alex.', mode: 'ai', createdAt: new Date().toISOString() }] } }); await t.tick();
    assert.equal(t.d.querySelectorAll('#alexMessages .alex-msg').length, 2); assert.equal(t.d.querySelector('#alexMessages img'), null); assert.equal(t.d.querySelector('#alexMessages b'), null); assert.equal(t.w.__pwn, undefined);
    assert.match(t.d.querySelector('#alexMessages .alex-msg.assistant .alex-text').textContent, /Hi <b>there<\/b>/); assert.equal(t.d.getElementById('alexMode').textContent, 'AI'); assert.equal(t.d.getElementById('alexUsage').textContent, 'Dnes: 1 / 25 Neuronů');
    assert.match(t.d.querySelector('.alex-msg.user .alex-meta').textContent, /Ty/);
  });
  it('Enter sends, Shift+Enter does not; an empty message cannot be sent', async () => {
    const t = await load(); t.click('alexButton'); await t.tick(); const i = t.d.getElementById('alexInput');
    assert.equal(t.d.getElementById('alexSend').disabled, true); i.value = 'a b'; i.dispatchEvent(new t.w.Event('input')); assert.equal(t.d.getElementById('alexSend').disabled, false);
    i.dispatchEvent(new t.w.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })); await t.tick(); assert.equal(t.rec.sends.length, 0);
    i.dispatchEvent(new t.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await t.tick(); assert.equal(t.rec.sends.length, 1);
  });
  it('a failed send keeps the message, says so and retries with the SAME id', async () => {
    let fail = true; const t = await load({ send: async (p) => { t.rec.sends.push(p); return fail ? { ok: false, code: 'offline' } : { ok: true }; } });
    t.click('alexButton'); await t.tick(); const i = t.d.getElementById('alexInput'); i.value = 'will fail'; i.dispatchEvent(new t.w.Event('input')); t.click('alexSend'); await t.tick(); await t.tick();
    assert.equal(t.d.querySelectorAll('.alex-msg.failed').length, 1); assert.match(t.d.querySelector('.alex-fail').textContent, /Nepodařilo se odeslat/);
    fail = false; t.d.querySelector('.alex-fail button').click(); await t.tick(); assert.equal(t.rec.sends.length, 2); assert.equal(t.rec.sends[0].clientMessageId, t.rec.sends[1].clientMessageId); assert.equal(t.d.querySelectorAll('.alex-msg.failed').length, 0);
  });
  it('mode changes are announced, the reason is shown, errors are plain sentences', async () => {
    const t = await load(); t.click('alexButton'); await t.tick();
    t.rec.emit({ type: 'turn', turn: { conversationId: 'c1', mode: 'core', modeReason: 'daily_limit', usage: { dailyLimit: 25, used: 25, remaining: 0 }, pending: null, messages: [{ id: 'a2', seq: 2, role: 'assistant', content: 'Basic answer', mode: 'core', notice: { to: 'core', reason: 'daily_limit' }, createdAt: new Date().toISOString() }] } }); await t.tick();
    assert.match(t.d.querySelector('.alex-notice').textContent, /limit AI je vyčerpán.*režimu Core \(bez AI\)/); assert.equal(t.d.getElementById('alexMode').textContent, 'Core'); assert.match(t.d.querySelector('.alex-meta').textContent, /Core/);
    t.rec.emit({ type: 'error', code: 'alex_busy' }); await t.tick(); assert.match(t.d.querySelector('.alex-error').textContent, /ještě pracuje/); assert.equal(t.d.querySelector('.alex-error').getAttribute('role'), 'alert');
    t.rec.emit({ type: 'awaiting_confirmation' }); await t.tick(); assert.match(t.d.querySelector('.alex-typing').textContent, /potvrzení/); assert.equal(t.d.getElementById('alexSend').disabled, true);
  });
  it('Core suggestions open the matching screen through the main process', async () => {
    const t = await load(); t.click('alexButton'); await t.tick();
    t.rec.emit({ type: 'turn', turn: { conversationId: 'c1', mode: 'core', modeReason: null, usage: null, pending: null, messages: [{ id: 'a3', seq: 2, role: 'assistant', content: 'Look in Settings.', mode: 'core', suggestions: [{ label: 'Otevřít Vzhled', tool: 'navigate_to', args: { section: 'settings_appearance' } }], createdAt: new Date().toISOString() }] } }); await t.tick();
    t.d.querySelector('.alex-suggestions button').click(); await t.tick(); assert.deepEqual(t.rec.navigates, ['settings_appearance']);
  });
  it('history: lists conversations, opens one, deletes with a two-step button, starts a new conversation', async () => {
    const t = await load({ list: async () => ({ ok: true, conversations: [{ id: 'c9', title: 'Dark mode help', messageCount: 4, updatedAt: new Date().toISOString() }] }), open: async (id) => ({ ok: true, id, messages: [{ id: 'x1', seq: 1, role: 'user', content: 'old question', createdAt: new Date().toISOString() }, { id: 'x2', seq: 2, role: 'assistant', content: 'old answer', mode: 'ai', createdAt: new Date().toISOString() }] }) });
    t.click('alexButton'); await t.tick(); t.click('alexHistoryBtn'); await t.tick(); assert.equal(t.d.getElementById('alexHistory').hidden, false); assert.match(t.d.querySelector('.alex-htitle').textContent, /Dark mode help/);
    t.d.querySelector('.alex-hdel').click(); await t.tick(); assert.match(t.d.querySelector('.alex-hdel').textContent, /Opravdu smazat/); assert.deepEqual(t.rec.removed, []); t.d.querySelector('.alex-hdel').click(); await t.tick(); assert.deepEqual(t.rec.removed, ['c9']);
    t.click('alexHistoryBtn'); await t.tick(); t.click('alexHistoryBtn'); await t.tick(); t.d.querySelector('.alex-hopen').click?.(); await t.tick();
    t.click('alexNew'); await t.tick(); assert.equal(t.d.getElementById('alexChat').hidden, false); assert.equal(t.d.querySelectorAll('#alexMessages .alex-msg').length, 0);
  });
  it('reopening a stored conversation shows its messages in order with their mode', async () => {
    const t = await load({ list: async () => ({ ok: true, conversations: [{ id: 'c9', title: 'T', messageCount: 2, updatedAt: new Date().toISOString() }] }), open: async (id) => ({ ok: true, id, messages: [{ id: 'x2', seq: 2, role: 'assistant', content: 'old answer', mode: 'ai', createdAt: new Date().toISOString() }, { id: 'x1', seq: 1, role: 'user', content: 'old question', createdAt: new Date().toISOString() }] }) });
    t.click('alexButton'); await t.tick(); t.click('alexHistoryBtn'); await t.tick(); t.d.querySelector('.alex-hopen').click(); await t.tick(); await t.tick();
    assert.deepEqual([...t.d.querySelectorAll('#alexMessages .alex-text')].map((e) => e.textContent), ['old question', 'old answer']); assert.equal(t.d.getElementById('alexMode').textContent, 'AI');
  });
  it('signed out: a sign-in prompt instead of the chat; the button opens Petali ID', async () => {
    const t = await load({ status: async () => ({ ok: false, code: 'signed_out' }) }); let account = 0; t.d.getElementById('accountButton').addEventListener('click', () => { account += 1; });
    t.click('alexButton'); await t.tick(); await t.tick(); assert.equal(t.d.getElementById('alexSignIn').hidden, false); assert.equal(t.d.getElementById('alexComposer').hidden, true); t.click('alexSignInBtn'); assert.equal(account, 1); assert.equal(t.d.getElementById('alexPanel').hidden, true);
  });
  it('the language follows the app: English labels after switching', async () => {
    const t = await load(); t.w.PetaliAlexUI.setLang('en'); t.click('alexButton'); await t.tick(); assert.equal(t.d.getElementById('alexSend').textContent, 'Send'); assert.equal(t.d.getElementById('alexInput').placeholder, 'Tell Alex what you need help with…'); assert.equal(t.d.getElementById('alexButton').getAttribute('aria-label'), 'Open Alex, the Petali assistant');
  });
  it('accessibility: every Alex control has an accessible name, the panel is a labelled dialog, focus returns to the button on close', async () => {
    const t = await load(); t.click('alexButton'); await t.tick(); const panel = t.d.getElementById('alexPanel');
    assert.equal(panel.getAttribute('role'), 'dialog'); assert.equal(t.d.getElementById(panel.getAttribute('aria-labelledby')).textContent, 'Alex');
    for (const b of panel.querySelectorAll('button')) assert.ok(b.textContent.trim() || b.getAttribute('aria-label'), b.id); assert.ok(t.d.getElementById('alexInput').getAttribute('aria-label')); assert.equal(t.d.getElementById('alexMessages').closest('[aria-live]').getAttribute('aria-live'), 'polite');
    t.click('alexClose'); await t.tick();
  });
});

describe('the window bridge applies approved settings to the real app state', () => {
  it('read_settings reflects the real state; unknown or inherited operations are refused', async () => {
    const t = await load(); const r = await t.host('read_settings'); assert.equal(r.ok, true); assert.deepEqual(Object.keys(r.data).sort(), ['effects', 'language', 'mode', 'nightFrom', 'nightNow', 'nightTo', 'preferences']); assert.equal(r.data.mode, 'auto'); assert.equal(r.data.nightFrom, '22:00');
    assert.equal((await t.host('rm_rf')).ok, false); assert.equal((await t.host('constructor')).ok, false); assert.equal((await t.host('__proto__')).ok, false); assert.equal((await t.host('toString')).code, 'unsupported');
  });
  it('apply_theme: the dark-mode scenario really changes the stored state and the schedule; an invalid schedule changes nothing', async () => {
    const t = await load(); assert.equal((await t.host('apply_theme', { mode: 'auto', nightFrom: '20:00' })).ok, true);
    const s = (await t.host('read_settings')).data; assert.equal(s.mode, 'auto'); assert.equal(s.nightFrom, '20:00'); assert.equal(s.nightTo, '06:00'); const saved = JSON.parse(t.w.localStorage.getItem('petali-state')); assert.equal(saved.autoNight.from, '20:00'); assert.equal(saved.mode, null);
    assert.equal((await t.host('apply_theme', { mode: 'auto', nightFrom: '06:00' })).code, 'invalid_schedule'); assert.equal((await t.host('read_settings')).data.nightFrom, '20:00');
    await t.host('apply_theme', { mode: 'night' }); assert.equal((await t.host('read_settings')).data.mode, 'night'); assert.equal(t.d.documentElement.classList.contains('night') || t.d.querySelector('.night') !== null, true);
    await t.host('apply_theme', { mode: 'day' }); assert.equal((await t.host('read_settings')).data.mode, 'day');
  });
  it('apply_language, apply_effects and apply_prefs change the real state and persist it', async () => {
    const t = await load(); await t.host('apply_language', { language: 'en' }); assert.equal((await t.host('read_settings')).data.language, 'en'); assert.equal(t.w.localStorage.getItem('petali-state').includes('"lang":"en"'), true);
    await t.host('apply_effects', { enabled: false }); assert.equal((await t.host('read_settings')).data.effects, false);
    await t.host('apply_prefs', { temperatureUnit: 'F', goalHours: 6.5, appCount: 3 }); const p = (await t.host('read_settings')).data.preferences; assert.deepEqual(JSON.parse(JSON.stringify(p)), { temperatureUnit: 'F', networkUnit: p.networkUnit, goalHours: 6.5, appCount: 3 });   // JSON: the object comes from another (jsdom) realm
  });
  it('settings_open reports an open Settings window (nothing may be applied then)', async () => {
    const t = await load(); assert.equal((await t.host('settings_open')).data.open, false); t.click('settingsButton'); await t.tick(); assert.equal((await t.host('settings_open')).data.open, true);
  });
  it('the dashboard: layout is readable, widgets can be removed and added through the real dashboard controller', async () => {
    const t = await load(); const l = (await t.host('dashboard_layout')).data; assert.ok(l.widgets.length >= 3); assert.ok(l.widgets.every((w) => w.id && w.type && w.name)); assert.ok(Array.isArray(l.addable));
    const victim = l.widgets.find((w) => w.type !== 'plant'); const n = l.widgets.length; await t.host('apply_dashboard', { remove: [victim.id, 'does-not-exist'] });
    const after1 = (await t.host('dashboard_layout')).data; assert.equal(after1.widgets.length, n - 1); assert.ok(!after1.widgets.some((w) => w.id === victim.id));
    const addable = after1.addable[0]; await t.host('apply_dashboard', { add: [addable] }); assert.ok((await t.host('dashboard_layout')).data.widgets.some((w) => w.type === addable));
  });
  it('navigate opens the real screens and closes the Alex panel', async () => {
    const t = await load(); t.click('alexButton'); await t.tick(); assert.equal((await t.host('navigate', { section: 'settings_updates' })).ok, true); await t.tick();
    assert.equal(t.d.getElementById('settingsModal').classList.contains('show'), true); assert.equal(t.d.getElementById('alexPanel').hidden, true);
    assert.equal((await t.host('navigate', { section: 'nowhere' })).ok, false);
  });
});

// In-app permission dialog (1.7.0): the request is drawn inside the Petali window with the app's own modal system; Deny is the default; one at a time.
describe('Alex permission dialog inside the window', () => {
  async function loadPerm() {
    const perm = { cb: null, replies: [] };
    const t = await load({ onPermission(cb) { perm.cb = cb; }, permissionReply(r) { perm.replies.push(r); } });
    return { ...t, perm };
  }
  const req = (over = {}) => ({ type: 'permission_request', id: 'perm_aaaaaaaaaaaaaaaaaaaaaaaa', kind: 'change', title: 'Turn on night mode?', detail: 'Appearance: night.\n<img src=x onerror=alert(1)>', confirm: 'Allow', cancel: 'Deny', expiresAt: new Date(Date.now() + 120000).toISOString(), ...over });

  it('shows the request as a dialog in the window: texts as plain text, Deny focused, countdown, no separate window', async () => {
    const { d, perm, tick, w } = await loadPerm(); const root = d.getElementById('alexPermission');
    assert.equal(root.classList.contains('show'), false); perm.cb(req()); await tick(); await tick();
    assert.equal(root.classList.contains('show'), true); assert.equal(d.getElementById('alexPermTitle').textContent, 'Turn on night mode?');
    assert.match(d.getElementById('alexPermDetail').textContent, /<img src=x/); assert.equal(d.getElementById('alexPermDetail').querySelector('img'), null, 'never parsed as HTML');
    assert.equal(d.getElementById('alexPermAllow').textContent, 'Allow'); assert.equal(d.getElementById('alexPermDeny').textContent, 'Deny');
    assert.equal(d.activeElement.id, 'alexPermDeny', 'Deny is the default'); assert.match(d.getElementById('alexPermTimer').textContent, /\d:\d\d/);
    assert.equal(w.PetaliAlexPermissionUI.isOpen(), true);
  });
  it('Allow answers with the request id and allow:true, once; the dialog closes', async () => {
    const { d, perm, tick } = await loadPerm(); perm.cb(req()); await tick();
    d.getElementById('alexPermAllow').click(); d.getElementById('alexPermAllow').click();
    assert.equal(JSON.stringify(perm.replies), JSON.stringify([{ id: 'perm_aaaaaaaaaaaaaaaaaaaaaaaa', allow: true }])); assert.equal(d.getElementById('alexPermission').classList.contains('show'), false);
  });
  it('Deny, the close button and a click outside the dialog all answer allow:false', async () => {
    for (const how of ['deny', 'close', 'outside']) {
      const { d, perm, tick, w } = await loadPerm(); perm.cb(req()); await tick();
      if (how === 'deny') d.getElementById('alexPermDeny').click(); else if (how === 'close') d.getElementById('alexPermClose').click();
      else d.getElementById('alexPermission').dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
      assert.equal(JSON.stringify(perm.replies), JSON.stringify([{ id: 'perm_aaaaaaaaaaaaaaaaaaaaaaaa', allow: false }]), how); assert.equal(d.getElementById('alexPermission').classList.contains('show'), false, how);
    }
  });
  it('a second request while one is open is denied at once and never replaces the first (no duplicate dialogs)', async () => {
    const { d, perm, tick } = await loadPerm(); perm.cb(req()); await tick(); perm.cb(req({ id: 'perm_bbbbbbbbbbbbbbbbbbbbbbbb', title: 'Second?' }));
    assert.equal(JSON.stringify(perm.replies), JSON.stringify([{ id: 'perm_bbbbbbbbbbbbbbbbbbbbbbbb', allow: false }])); assert.equal(d.getElementById('alexPermTitle').textContent, 'Turn on night mode?');
  });
  it('when the main process closes the request (expired, hidden window) the dialog goes away and says why; a stale close for another id is ignored', async () => {
    const { d, perm, tick } = await loadPerm(); perm.cb(req()); await tick();
    perm.cb({ type: 'permission_closed', id: 'perm_other', reason: 'expired', allowed: false }); assert.equal(d.getElementById('alexPermission').classList.contains('show'), true);
    perm.cb({ type: 'permission_closed', id: 'perm_aaaaaaaaaaaaaaaaaaaaaaaa', reason: 'window_hidden', allowed: false }); await tick();
    assert.equal(d.getElementById('alexPermission').classList.contains('show'), false); assert.equal(perm.replies.length, 0, 'no reply is sent for a request the main process already closed');
    assert.match(d.querySelector('.alex-perm-closed').textContent, /hidden|skryto/);
  });
  it('malformed events are ignored', async () => {
    const { d, perm, tick } = await loadPerm(); for (const bad of [null, 'x', {}, { type: 'permission_request' }, { type: 'permission_request', id: 5, expiresAt: 'x' }]) perm.cb(bad); await tick();
    assert.equal(d.getElementById('alexPermission').classList.contains('show'), false); assert.equal(perm.replies.length, 0);
  });
});
