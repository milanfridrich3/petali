// Login, registration and the "server unreachable" screen.
import { ApiError } from './api.js';
import { h, clear, brandMark } from './ui.js';
import { BASE } from './router.js';
import { PASSWORD_MIN, PASSWORD_HINT, passwordProblem } from './auth-rules.js';

const MESSAGES = {
  code_invalid: 'That code is not right. Check it, or ask for a new one.', code_expired: 'The code has expired. Ask for a new one.', code_locked: 'Too many wrong codes. Go back and sign in again.', too_many_codes: 'Too many codes were requested. Wait a few minutes.', resend_too_soon: 'A code was just sent. Wait a minute before asking for another.',
  invalid_credentials: 'Email or password is incorrect.', email_taken: 'An account with this email already exists. Sign in instead.', weak_password: null,
  google_not_configured: 'Google sign-in is not set up on this server yet. Use your email and password instead.',
  too_many_attempts: 'Too many attempts. Please wait a moment and try again.', rate_limited: 'Too many requests. Please wait a moment and try again.', validation_failed: 'Please check the highlighted fields.', inappropriate_text: 'This text contains words that are not allowed. Please choose another.',
};
export function describeAuthError(e) {
  if (!(e instanceof ApiError)) return 'Something went wrong. Please try again.';
  if (e.code === 'google_not_configured') return MESSAGES.google_not_configured;   // a 503, but not a cold start: the server is up and simply has no Google set up
  if (e.transient) return e.status === 429 ? `Too many attempts. Try again in ${e.retryAfter ? `${e.retryAfter} seconds` : 'a moment'}.` : 'Cannot reach the Petali server right now. It may be starting up - wait a few seconds and try again. Nothing was changed.';
  return MESSAGES[e.code] || e.message || 'Sign-in failed.';
}

// What the server said happened to a Google sign-in (the callback sends the browser back to /id/login?google=<reason>).
export const GOOGLE_REASONS = {
  cancelled: 'Google sign-in was cancelled. Nothing was changed.',
  expired: 'The Google sign-in took too long or was started in another browser. Please try again.',
  invalid: 'The Google sign-in could not be verified. Please try again.',
  failed: 'Google sign-in did not work. Please try again.',
  unavailable: 'Google could not be reached. Please try again in a moment.',
  not_configured: 'Google sign-in is not set up on this server yet. Use your email and password instead.',
  needs_verification: 'An account with this email already exists, but its email is not confirmed yet, and email confirmation is not available at the moment. Sign in with that account\'s password instead.',
  mismatch: 'This Petali account is already connected to a different Google account.',
  email_unverified: 'Google says that email address is not verified, so it cannot be used to sign in.',
};
const G_LOGO = '<path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>';
// "Continue with Google": a normal button (works for keyboard and touch). The page only ever receives Google's URL; the code comes back to the SERVER.
export function googleButton(ctx, { next, show, label = 'Continue with Google', go = (u) => location.assign(u) }) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 48 48'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', 'g-logo'); svg.innerHTML = G_LOGO;
  const text = h('span', { text: label });
  const b = h('button', { class: 'btn btn-google', type: 'button', id: 'google-btn' }, svg, text);
  const reset = () => { b.disabled = false; text.textContent = label; };
  window.addEventListener('pageshow', (e) => { if (e.persisted) reset(); });        // back from Google (bfcache): the button works again
  b.onclick = async () => {
    b.disabled = true; text.textContent = 'Opening Google…'; show('');
    try {
      const r = await ctx.api.googleStart(next && next !== BASE ? next : undefined);
      if (!r || typeof r.authUrl !== 'string' || !r.authUrl.startsWith('https://accounts.google.com/')) throw new ApiError('Unexpected answer from the server.', { status: 502, code: 'bad_response' });
      go(r.authUrl);
    } catch (e) { show(describeAuthError(e)); reset(); }
  };
  return b;
}

// ---- registration: a short multi-step flow (shared rules: vendor/registration-flow.js, the same file the Windows app uses) -----------------------------------
// Steps: Account (email, password) -> About you (name, date of birth) -> Confirm (terms, newsletter choice). Going back keeps everything that was typed (the
// draft lives only in this page's memory and is cleared when registration succeeds or the page is left). The newsletter box is UNTICKED and only a ticked box is sent.
// What the account type (derived from the date of birth, exactly as the server does it) means for the person. Shared wording: vendor/registration-flow.js.
function typeNote(dob) {
  const F = globalThis.PetaliRegistrationFlow; const k = F.accountTypeFor(dob); if (!k || k === 'adult') return null;
  const X = F.TEXT.en; return h('p', { class: k === 'child' ? 'banner banner-warn' : 'banner', role: 'note' }, h('strong', { text: `${k === 'child' ? X.typeChild : X.typeMinor}. ` }), k === 'child' ? X.noteChild : X.noteMinor);
}
export function registerWizard(ctx, { show = () => {} } = {}) {
  const F = globalThis.PetaliRegistrationFlow;
  const draft = F.emptyDraft(); let step = 'account'; let busy = false;
  const root = h('div', { class: 'wizard' }); const bar = h('ol', { class: 'wz-steps', 'aria-label': 'Registration progress' }); const body = h('div', { class: 'wz-body' });
  const banner = h('p', { class: 'form-error', role: 'alert', hidden: true });
  root.append(bar, body);
  const setBanner = (t) => { banner.textContent = t || ''; banner.hidden = !t; };
  const errs = {};
  function paintBar() {
    const pr = F.progress(step); clear(bar);
    for (const st of pr.steps) bar.append(h('li', { class: `wz-step wz-${st.state}`, 'aria-current': st.state === 'current' ? 'step' : null }, h('span', { class: 'wz-dot', 'aria-hidden': 'true', text: st.state === 'done' ? '\u2713' : String(F.STEPS.indexOf(st.id) + 1) }), h('span', { class: 'wz-label', text: st.title })));
    return pr;
  }
  const field = (id, label, input, hint) => {
    const err = h('small', { class: 'field-error', id: `${id}-err`, role: 'alert', hidden: !errs[id], text: errs[id] || '' });
    if (errs[id]) { input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', `${id}-err`); }
    return h('div', { class: 'field' }, h('label', { for: id, text: label }), input, hint ? h('small', { class: 'hint', text: hint }) : null, err);
  };
  const bind = (input, key) => { input.value = draft[key] || ''; input.addEventListener('input', () => { draft[key] = input.value; if (errs[key]) { delete errs[key]; input.removeAttribute('aria-invalid'); const e = body.querySelector(`#${key}-err`); if (e) { e.hidden = true; e.textContent = ''; } } }); return input; };
  function go(to) { step = to; setBanner(''); render(); }
  function tryNext() {
    const r = F.validateStep(step, draft); for (const k of Object.keys(errs)) delete errs[k]; Object.assign(errs, r.errors);
    if (!r.ok) { render(); const first = F.FIELDS[step].find((k) => errs[k]); const el = first && body.querySelector(`#${first}`); if (el) el.focus(); return; }
    go(F.next(step));
  }
  function nav(primaryLabel, onPrimary) {
    const back = F.prev(step);
    return h('div', { class: 'wz-nav' }, back ? h('button', { class: 'btn', type: 'button', id: 'wz-back', onclick: () => go(back) }, 'Back') : h('span'), h('button', { class: 'btn btn-primary', type: 'submit', id: 'wz-next', disabled: busy }, primaryLabel));
  }
  function render() {
    const pr = paintBar(); clear(body);
    body.append(h('p', { class: 'wz-count muted small', 'aria-live': 'polite', text: `${pr.label}: ${pr.title}` }));
    let form;
    if (step === 'account') {
      const email = bind(h('input', { id: 'email', name: 'email', type: 'email', autocomplete: 'email', inputmode: 'email', autocapitalize: 'none', spellcheck: 'false' }), 'email');
      const pw = bind(h('input', { id: 'password', name: 'password', type: 'password', autocomplete: 'new-password' }), 'password');
      const pw2 = bind(h('input', { id: 'passwordRepeat', name: 'passwordRepeat', type: 'password', autocomplete: 'new-password' }), 'passwordRepeat');
      form = h('form', { novalidate: true, onsubmit: (e) => { e.preventDefault(); tryNext(); } }, field('email', 'Email', email, 'We send a confirmation link to this address.'), field('password', 'Password', pw, PASSWORD_HINT), field('passwordRepeat', 'Repeat password', pw2), nav('Continue'));
      setTimeout(() => email.focus(), 0);
    } else if (step === 'profile') {
      const name = bind(h('input', { id: 'displayName', name: 'displayName', type: 'text', autocomplete: 'nickname', maxlength: 50 }), 'displayName');
      const dob = bind(h('input', { id: 'dateOfBirth', name: 'dateOfBirth', type: 'date', autocomplete: 'bday', min: '1900-01-01', max: new Date().toISOString().slice(0, 10) }), 'dateOfBirth');
      form = h('form', { novalidate: true, onsubmit: (e) => { e.preventDefault(); tryNext(); } }, field('displayName', 'Name (optional)', name, 'Shown in your account and, if you join one, in your family.'), field('dateOfBirth', 'Date of birth', dob, 'Only used to decide whether the account needs a parent\u2019s approval. It is never shown anywhere.'), nav('Continue'));
      const typeEl = h('div', { id: 'type-note', 'aria-live': 'polite' }); const paintType = () => { clear(typeEl); const n = typeNote(draft.dateOfBirth); if (n) typeEl.append(n); };
      dob.addEventListener('input', paintType); dob.addEventListener('change', paintType); paintType(); form.insertBefore(typeEl, form.lastElementChild);
      setTimeout(() => (draft.dateOfBirth ? name : (errs.dateOfBirth ? dob : name)).focus(), 0);
    } else {
      const terms = h('input', { type: 'checkbox', id: 'termsAccepted', checked: draft.termsAccepted === true }); terms.onchange = () => { draft.termsAccepted = terms.checked; if (errs.termsAccepted) { delete errs.termsAccepted; const e = body.querySelector('#termsAccepted-err'); if (e) { e.hidden = true; e.textContent = ''; } } };
      const news = h('input', { type: 'checkbox', id: 'newsletter', checked: draft.newsletter === true }); news.onchange = () => { draft.newsletter = news.checked; };
      const row = (label, value, to) => h('div', { class: 'wz-row' }, h('div', {}, h('div', { class: 'muted small', text: label }), h('div', { class: 'wz-val', text: value })), h('button', { class: 'link', type: 'button', onclick: () => go(to), 'aria-label': `Change ${label}` }, 'Change'));
      const termsErr = h('small', { class: 'field-error', id: 'termsAccepted-err', role: 'alert', hidden: !errs.termsAccepted, text: errs.termsAccepted || '' });
      form = h('form', { novalidate: true, onsubmit: (e) => { e.preventDefault(); submit(); } },
        h('div', { class: 'wz-summary' }, row('Email', draft.email.trim(), 'account'), row('Name', draft.displayName.trim() || 'Not set', 'profile'), row('Date of birth', draft.dateOfBirth, 'profile'), (() => { const k = F.accountTypeFor(draft.dateOfBirth); return k ? h('div', { class: 'wz-row' }, h('div', {}, h('div', { class: 'muted small', text: F.TEXT.en.typeLabel }), h('div', { class: 'wz-val', text: k === 'child' ? F.TEXT.en.typeChild : k === 'minor' ? F.TEXT.en.typeMinor : F.TEXT.en.typeAdult }))) : null; })(), typeNote(draft.dateOfBirth)),
        h('label', { class: 'check wz-check', for: 'termsAccepted' }, terms, h('span', {}, 'I accept the ', h('a', { href: '/terms', target: '_blank', rel: 'noopener', text: 'Terms of Service' }), ' and have read the ', h('a', { href: '/privacy', target: '_blank', rel: 'noopener', text: 'Privacy Policy' }), '.')), termsErr,
        h('label', { class: 'check wz-check', for: 'newsletter' }, news, h('span', {}, 'Send me the Petali Newsletter: tips and news, about once a month at most. Optional; you can unsubscribe at any time in the settings or with the link in every email.')),
        banner, nav(busy ? 'Please wait\u2026' : F.accountTypeFor(draft.dateOfBirth) === 'child' ? F.TEXT.en.createChild : 'Create account'));
    }
    body.append(form);
  }
  async function submit() {
    if (busy) return; const bad = F.firstInvalidStep(draft); if (bad) { for (const k of Object.keys(errs)) delete errs[k]; Object.assign(errs, F.validateStep(bad, draft).errors); go(bad); return; }
    busy = true; setBanner(''); render();
    try {
      await ctx.session.register(draft.email.trim(), draft.password, draft.displayName.trim() || undefined, draft.dateOfBirth, draft.newsletter === true ? { subscribe: true, version: F.NEWSLETTER_CONSENT_TEXT_VERSION } : undefined);
      draft.password = ''; draft.passwordRepeat = '';
    } catch (err) {
      busy = false; const text = err instanceof ApiError && err.code === 'weak_password' ? err.message : describeAuthError(err);
      const back = err instanceof ApiError && !err.transient ? F.stepForServerError({ code: err.code, fields: err.fields }) : 'confirm';
      if (back === 'account') { draft.password = ''; draft.passwordRepeat = ''; errs.password = text; } else if (back === 'profile') { errs[err.code === 'inappropriate_text' ? 'displayName' : 'dateOfBirth'] = text; }
      step = back; render(); if (back === 'confirm') setBanner(text);
    }
  }
  render();
  return root;
}

export function authView(ctx, { mode, next, search }) {
  const wrap = h('div', { class: 'auth' });
  const view = { el: wrap, stop() {}, title: mode === 'register' ? 'Create account' : mode === 'unreachable' ? 'Cannot connect' : 'Sign in' };
  if (mode === 'unreachable') {
    const reason = ctx.session.state().reason; const tooMany = reason === 'rate_limited' || reason === 'too_many_attempts';
    wrap.append(h('div', { class: 'auth-card' }, h('div', { class: 'auth-brand' }, brandMark('lg'), 'petali'), h('h1', { text: tooMany ? 'Too many requests' : 'Cannot reach Petali' }), h('p', { class: 'intro', text: tooMany ? 'Petali received a lot of requests from this network. Wait a minute, then try again. Nothing was lost.' : 'The Petali server did not answer, and this browser has no saved data yet. It may be starting up after a quiet period.' }),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.session.retry() }, 'Try again')));
    return view;
  }
  const reg = mode === 'register';
  const msg = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const gReason = search && search.get ? search.get('google') : null;
  const notice = ctx.session.state().reason === 'session_ended' ? h('p', { class: 'banner banner-warn', text: 'Your session has ended. Please sign in again.' })
    : ctx.session.state().reason === 'account_deleted' ? h('p', { class: 'banner', role: 'status', text: 'Your account was deleted. Everything stored in Petali Cloud for it has been erased.' }) : null;
  const email = h('input', { id: 'email', name: 'email', type: 'email', autocomplete: 'email', required: true, inputmode: 'email', autocapitalize: 'none', spellcheck: 'false' });
  const password = h('input', { id: 'password', name: 'password', type: 'password', autocomplete: 'current-password', required: true, minlength: 1 });
  const name = null;
  // Date of birth (Petali 1.7.0): the server classifies the account from it and never returns it. Plain YYYY-MM-DD, not in the future.
  const dob = null;
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Sign in');
  const field = (label, input, hint) => h('div', { class: 'field' }, h('label', { for: input.id, text: label }), input, hint ? h('small', { text: hint }) : null);
  const form = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); msg.hidden = true;
    if (!email.value.trim() || !password.value) { msg.textContent = 'Enter your email and password.'; msg.hidden = false; return; }
    submit.disabled = true; submit.textContent = 'Please wait…';
    try {
      const r = await ctx.session.login(email.value.trim(), password.value);
      if (r && r.twoFactorRequired) { password.value = ''; codeStep(r.challenge); return; }       // password right, a code is still needed: no session yet
    }
    catch (err) {
      const text = err instanceof ApiError && err.code === 'weak_password' ? err.message : describeAuthError(err);
      msg.textContent = text; msg.hidden = false; submit.disabled = false; submit.textContent = 'Sign in'; password.value = ''; password.focus();
    }
  } },
  field('Email', email), field('Password', password), msg, submit);
  // Second step of a sign-in with email two-factor: the 6-digit code from the email, or a recovery code.
  const codeHolder = h('div', { class: 'tf-step', hidden: true });
  function codeStep(ch) {
    let challenge = ch; clear(codeHolder); codeHolder.hidden = false; form.hidden = true;
    const code = h('input', { id: 'tf-code', name: 'code', type: 'text', autocomplete: 'one-time-code', inputmode: 'text', autocapitalize: 'characters', spellcheck: 'false', maxlength: 12, required: true });
    const out = h('p', { class: 'form-error', role: 'alert', hidden: true }); const info = h('p', { class: 'banner', role: 'status', hidden: true });
    const say = (el, t) => { out.hidden = true; info.hidden = true; el.textContent = t; el.hidden = !t; };
    const lead = () => (challenge.codeSent ? 'We sent a code to your email address. Enter it below, or use one of your recovery codes.' : challenge.reason === 'not_configured' ? 'This server cannot send email right now. Use one of your recovery codes.' : 'The code could not be sent. Try sending it again, or use one of your recovery codes.');
    const leadEl = h('p', { class: 'intro', text: lead() });
    const verify = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Sign in');
    const resend = h('button', { class: 'btn', type: 'button' }, 'Send the code again');
    resend.onclick = async () => { resend.disabled = true; try { challenge = await ctx.session.loginCodeResend(challenge.challengeId); leadEl.textContent = lead(); say(info, challenge.codeSent ? 'A new code is on its way.' : ''); } catch (err) { say(out, describeAuthError(err)); } setTimeout(() => { resend.disabled = false; }, 15000); };
    const back = h('button', { class: 'link', type: 'button', onclick: () => { codeHolder.hidden = true; form.hidden = false; password.focus(); } }, 'Back');
    codeHolder.append(h('h2', { text: 'Email verification' }), leadEl, h('form', { novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); say(out, ''); if (!code.value.trim()) { say(out, 'Enter the code.'); return; }
      verify.disabled = true;
      try { await ctx.session.loginCode(challenge.challengeId, code.value.trim()); }
      catch (err) { verify.disabled = false; code.value = ''; say(out, describeAuthError(err)); code.focus(); }
    } }, h('div', { class: 'field' }, h('label', { for: 'tf-code', text: 'Code from the email' }), code), out, info, verify), h('div', { class: 'inline' }, resend, back));
    setTimeout(() => code.focus(), 0);
  }
  const q = next && next !== BASE ? `?next=${encodeURIComponent(next)}` : '';
  const gMsg = h('p', { class: 'g-error', role: 'alert', hidden: !gReason || !GOOGLE_REASONS[gReason], text: (gReason && GOOGLE_REASONS[gReason]) || '' });
  const showG = (t) => { gMsg.textContent = t; gMsg.hidden = !t; };
  const google = h('div', { class: 'google-block' }, googleButton(ctx, { next, show: showG, label: 'Continue with Google' }), gMsg, h('div', { class: 'or-divider', role: 'separator' }, h('span', { text: 'or use your email' })));
  if (gReason) { try { history.replaceState({}, '', `${BASE}/${reg ? 'register' : 'login'}${q}`); } catch { /* not important */ } }
  wrap.append(h('div', { class: 'auth-card' }, h('div', { class: 'auth-brand' }, brandMark('lg'), 'petali'), h('h1', { text: reg ? 'Create your Petali ID' : 'Welcome back' }),
    h('p', { class: 'intro', text: reg ? 'One account for every computer you run Petali on - your plant and history, from any browser.' : 'Sign in to see your computers, your plant and your history.' }), notice, google, reg ? registerWizard(ctx) : form, codeHolder,
    reg ? h('p', { class: 'legal-note muted small' }, 'Signing up with Google? ', h('a', { href: '/terms', target: '_blank', rel: 'noopener', text: 'Terms of Service' }), ' and ', h('a', { href: '/privacy', target: '_blank', rel: 'noopener', text: 'Privacy Policy' }), ' apply to it as well.') : null,
    h('p', { class: 'switch muted' }, reg ? 'Already have an account? ' : 'New to Petali? ', h('a', { href: `${BASE}/${reg ? 'login' : 'register'}${q}`, text: reg ? 'Sign in' : 'Create an account' })),
    h('p', { class: 'back-link muted' }, h('a', { href: '/', text: '← Back to the Petali website' }))));
  if (!reg) setTimeout(() => email.focus(), 0);
  return view;
}

// ---- email verification --------------------------------------------------------------------------------------------------------------------
// Email confirmation is live (Resend). The wording below still follows what the server REALLY did with each message (sent / not configured / failed), so a server
// without an email provider says so plainly instead of promising a mail. Setting this to false hides the "Send a new link" button again.
export const EMAIL_CONFIRMATION_AVAILABLE = true;

// The wording of what really happened with the email. Never says "sent" unless the server's provider accepted the message.
export function verificationNotice(info, email) {
  if (!info) return null;
  if (info.sent) return { kind: 'ok', text: `We sent a confirmation link to ${email || 'your email address'}. Open it to finish setting up your Petali ID.` };
  if (info.reason === 'not_configured') return { kind: 'ok', text: 'Your account is ready. Email confirmation is not available yet, so no confirmation message was sent and your email shows as "Not confirmed yet". You can use Petali ID normally.' };
  return { kind: 'warn', text: 'Your account is ready, but the confirmation email could not be sent. Use "Send a new link" in a moment.' };
}

export const RESEND_TEXT = { resend_too_soon: 'A message was just sent. Please wait a minute before asking for another.', email_not_configured: 'This server cannot send email yet, so no message was sent.', email_delivery_failed: 'The email could not be sent. Please try again in a few minutes.', already_verified: 'Your email address is already confirmed.' };

// One place for the resend button, used by the banner and the verify page. `onDone(kind, text)` reports the outcome; the button is disabled for a minute after a success.
export function resendButton(ctx, { label = 'Send a new link', onDone = () => {} } = {}) {
  const b = h('button', { class: 'btn', type: 'button' }, label);
  b.onclick = async () => {
    b.disabled = true;
    try { await ctx.api.post('/v1/auth/resend-verification', {}); onDone('ok', 'A new confirmation link is on its way. It can take a minute to arrive.'); setTimeout(() => { b.disabled = false; }, 60000); }
    catch (e) {
      const known = e instanceof ApiError && RESEND_TEXT[e.code];
      if (e instanceof ApiError && e.code === 'already_verified') { try { const a = await ctx.api.get('/v1/account'); ctx.session.updateUser(a.user); } catch { /* the banner refreshes on the next load */ } }
      onDone('bad', known || (e instanceof ApiError && e.transient ? 'Cannot reach the server right now. Nothing was sent.' : (e instanceof ApiError && e.message) || 'Could not send the email.'));
      b.disabled = false;
    }
  };
  return b;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Refreshing the signed-in user (below) makes the app re-render this same route AFTER the token was removed from the address bar. The new view must show the
// success that just happened, not "link incomplete": remember it for a few seconds (memory only, nothing is stored).
let recentSuccess = null;
export const forgetRecentVerification = () => { recentSuccess = null; };
// /id/verify?token=...  (the link in the email). The token is removed from the address bar at once so it cannot leak through history or a screenshot.
export function verifyView(ctx, { search, delays = [2000, 5000, 9000] }) {
  const token = search.get('token');
  try { if (token) history.replaceState({}, '', `${BASE}/verify`); } catch { /* not important */ }
  const wrap = h('div', { class: 'auth' }); const card = h('div', { class: 'auth-card verify', 'aria-live': 'polite' }); wrap.append(card);
  const view = { el: wrap, stop() { stopped = true; }, title: 'Confirm email' }; let stopped = false;
  const head = () => h('div', { class: 'auth-brand' }, brandMark('lg'), 'petali');
  const paint = (kind, title, text, ...extra) => { if (stopped) return; clear(card); card.append(head(), h('div', { class: `verify-icon verify-${kind}`, 'aria-hidden': 'true', text: kind === 'ok' ? '✓' : kind === 'wait' ? '' : '!' }), h('h1', { text: title }), h('p', { class: 'intro', text }), ...extra); };
  const authed = () => ctx.session.state().status === 'authenticated';
  const goOn = () => h('a', { class: 'btn btn-primary', href: authed() ? `${BASE}/` : `${BASE}/login`, text: authed() ? 'Open Petali ID' : 'Sign in' });
  // A link that expired (or was replaced) can ask for a fresh one without signing in: the link itself is the proof. Same neutral answer whatever the outcome.
  const linkResend = () => { const out = h('p', { class: 'banner', role: 'status', hidden: true }); const b = h('button', { class: 'btn btn-primary', type: 'button' }, 'Send me a new link');
    b.onclick = async () => { b.disabled = true; try { await ctx.api.post('/v1/auth/resend-verification-by-link', { token }, { auth: false }); out.textContent = 'If that link belonged to an account that still needs confirming, a new one is on its way. It can take a minute to arrive.'; }
      catch (e) { out.textContent = e instanceof ApiError && e.transient ? 'Cannot reach the server right now. Nothing was sent.' : 'Could not ask for a new link. Try again in a moment.'; b.disabled = false; } out.hidden = false; };
    return [b, out]; };
  const resendBlock = (note) => { const out = h('p', { class: 'form-error', role: 'alert', hidden: true }); const ok = h('p', { class: 'banner', role: 'status', hidden: true });
    return authed() ? [note ? h('p', { class: 'muted small', text: note }) : null, resendButton(ctx, { onDone: (k, t) => { const el = k === 'ok' ? ok : out; out.hidden = true; ok.hidden = true; el.textContent = t; el.hidden = false; } }), out, ok]
      : [...(token ? linkResend() : []), h('p', { class: 'muted small', text: 'Or sign in to Petali ID and ask for a new link there.' }), h('a', { class: 'btn', href: `${BASE}/login`, text: 'Sign in' })]; };
  const paintSuccess = (status) => paint('ok', status === 'already_verified' ? 'Already confirmed' : 'Email confirmed', status === 'already_verified' ? 'This email address was already confirmed. You are all set.' : 'Thank you. Your Petali ID is confirmed.', goOn());
  async function run() {
    if (!token && recentSuccess && Date.now() - recentSuccess.at < 15000) { paintSuccess(recentSuccess.status); return; }
    if (!token) { paint('bad', 'This link is incomplete', 'The confirmation link is missing its code. Open the link from the email again, or ask for a new one.', ...resendBlock()); return; }
    paint('wait', 'Confirming your email…', 'One moment.');
    for (let i = 0; i < 4; i += 1) {
      try {
        const r = await ctx.api.post('/v1/auth/verify-email', { token }, { auth: false });
        recentSuccess = { at: Date.now(), status: r.status };
        paintSuccess(r.status);
        if (authed()) { try { const a = await ctx.api.get('/v1/account'); ctx.session.updateUser(a.user); } catch { /* the banner refreshes on the next load */ } }
        return;
      } catch (e) {
        if (!(e instanceof ApiError)) { paint('bad', 'Something went wrong', 'Please try again.', h('button', { class: 'btn', type: 'button', onclick: run }, 'Try again')); return; }
        if (e.code === 'verification_expired') { paint('bad', 'This link has expired', 'Confirmation links work for a limited time. Ask for a new one.', ...resendBlock()); return; }
        if (e.status >= 400 && e.status < 500 && e.status !== 429 && e.status !== 408) { paint('bad', 'This link is not valid', 'It may have been changed, already replaced by a newer one, or belong to an address that is no longer on the account.', ...resendBlock()); return; }
        if (i < 3 && (e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504)) { paint('wait', 'Waking up the Petali server…', 'It was asleep. This can take up to a minute.'); await sleep(delays[i]); if (stopped) return; continue; }
        paint('bad', 'Cannot confirm right now', 'The Petali server could not be reached. Nothing was changed. Try again in a moment.', h('button', { class: 'btn btn-primary', type: 'button', onclick: run }, 'Try again')); return;
      }
    }
  }
  run();
  return view;
}

// /id/unsubscribe?token=...  (the link at the bottom of every Petali Newsletter). It works WITHOUT signing in: the token is the credential. The unsubscribe is sent
// as soon as the page opens (a POST, so a mail scanner that only fetches the page cannot unsubscribe anyone), and the token is removed from the address bar.
export function unsubscribeView(ctx, { search }) {
  const token = search.get('token');
  try { if (token) history.replaceState({}, '', `${BASE}/unsubscribe`); } catch { /* not important */ }
  const wrap = h('div', { class: 'auth' }); const card = h('div', { class: 'auth-card verify', 'aria-live': 'polite' }); wrap.append(card);
  const paint = (kind, title, text, ...extra) => { clear(card); card.append(h('div', { class: 'auth-brand' }, brandMark('lg'), 'petali'), h('div', { class: `verify-icon verify-${kind}`, 'aria-hidden': 'true', text: kind === 'ok' ? '\u2713' : kind === 'wait' ? '' : '!' }), h('h1', { text: title }), h('p', { class: 'intro', text }), ...extra); };
  const settings = h('a', { class: 'btn', href: `${BASE}/settings`, text: 'Newsletter settings' });
  async function run() {
    if (!token) { paint('bad', 'This link is incomplete', 'The unsubscribe link is missing its code. Open the link from the email again, or change the newsletter in the settings of your Petali ID.', settings); return; }
    paint('wait', 'Unsubscribing\u2026', 'One moment.');
    try { await ctx.api.post('/v1/newsletter/unsubscribe', { token }, { auth: false }); paint('ok', 'You are unsubscribed', 'You will not receive the Petali Newsletter any more. You can subscribe again at any time in the settings of your Petali ID.', settings); }
    catch (e) {
      if (e instanceof ApiError && e.transient) paint('bad', 'Could not reach the server', 'Nothing was changed. Please try the link again in a moment.', h('button', { class: 'btn btn-primary', type: 'button', onclick: run }, 'Try again'));
      else paint('bad', 'This link is not valid', 'The unsubscribe link is not valid. You can turn the newsletter off in the settings of your Petali ID instead.', settings);
    }
  }
  run();
  return { el: wrap, stop() {}, title: 'Unsubscribe' };
}
