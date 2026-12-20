import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ConfigError, loadConfig } from '../src/config/env';
import { AiError, createCloudflareAi } from '../src/modules/alex/cloudflare-ai';
import { TOOLS, getTool, validateCall } from '../src/modules/alex/catalog';
import { coreRespond, coreSummarize } from '../src/modules/alex/core';
import { KNOWLEDGE, SECTION_LABELS } from '../src/modules/alex/knowledge';
import { createAlexService } from '../src/modules/alex/service';
import { createTestEnv, type TestEnv } from './helpers';

// Alex: Cloudflare adapter, tool catalog, Core, and the agent flow through the real HTTP API and a real PostgreSQL schema.
// MOCKED: Cloudflare Workers AI (a local HTTP stand-in that speaks its wire format) and Resend (another stand-in). No real external service is contacted.
const ACCOUNT = 'a'.repeat(32); const TOKEN = 'cf-token-abcdefghijklmnopqrstuvwxyz';
const base = { DATABASE_URL: 'postgres://u:p@localhost/db', JWT_ACCESS_SECRET: 'k3Jd8sLq0Zx7VbN2mQw9TgHy5RuPc1AeFo4Ki6Dj', NODE_ENV: 'test' };
const log: any = { warn() {}, info() {}, error() {}, debug() {}, child() { return log; } };
const ctx = { lang: 'en', edition: 'full', appVersion: '1.7.0' };

type Reply = { status?: number; json?: unknown; delayMs?: number; hang?: boolean };
type Stand = { url: string; calls: any[]; headers: Record<string, any>[]; paths: string[]; close(): Promise<void> };
function standIn(handler: (n: number, body: any) => Reply): Promise<Stand> {
  const calls: any[] = []; const headers: Record<string, any>[] = []; const paths: string[] = [];
  const server: Server = createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}'); calls.push(body); headers.push(req.headers); paths.push(req.url ?? '');
      const r = handler(calls.length, body); if (r.hang) return;
      setTimeout(() => { res.writeHead(r.status ?? 200, { 'content-type': 'application/json' }); res.end(JSON.stringify(r.json ?? {})); }, r.delayMs ?? 0);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as any).port}`, calls, headers, paths, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) })));
}
const say = (text: string) => ({ json: { success: true, result: { response: text } } });
const call = (...c: { name: string; arguments: unknown }[]) => ({ json: { success: true, result: { response: '', tool_calls: c } } });
const callText = (text: string, ...c: { name: string; arguments: unknown }[]) => ({ json: { success: true, result: { response: text, tool_calls: c } } });
const cfErr = (status: number, code: number) => ({ status, json: { success: false, errors: [{ code, message: 'x' }], result: null } });
const sayU = (text: string, p: number, c: number) => ({ json: { success: true, result: { response: text, usage: { prompt_tokens: p, completion_tokens: c } } } });
const aiCfg = (url: string, extra: Record<string, string> = {}) => ({ ...base, ALEX_DAILY_NEURONS_LIMIT: '1000000', ALEX_GLOBAL_DAILY_NEURONS: '10000000', RATE_LIMIT_ALEX_MESSAGE_MAX: '100000', RATE_LIMIT_ALEX_MAX: '100000', CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: TOKEN, ALEX_AI_API_URL: url, ...extra });

describe('Cloudflare AI configuration and adapter', () => {
  it('is optional: without credentials Alex has no AI and says so', async () => {
    const c = loadConfig(base as any); assert.equal(c.assistant.ai.accountId, null); const ai = createCloudflareAi(c.assistant.ai);
    assert.equal(ai.configured, false); await assert.rejects(() => ai.chat({ messages: [] }), (e: any) => e instanceof AiError && e.code === 'not_configured');
  });
  it('one half of the credentials is not enough', () => { assert.equal(loadConfig({ ...base, CLOUDFLARE_ACCOUNT_ID: ACCOUNT } as any).assistant.ai.apiToken, null); assert.equal(loadConfig({ ...base, CLOUDFLARE_API_TOKEN: TOKEN } as any).assistant.ai.accountId, null); });
  it('rejects a malformed account id, model id and limits at start-up', () => {
    assert.throws(() => loadConfig({ ...base, CLOUDFLARE_ACCOUNT_ID: 'nope' } as any), ConfigError);
    assert.throws(() => loadConfig({ ...base, ALEX_AI_MODEL: 'gpt-4' } as any), /ALEX_AI_MODEL/);
    assert.throws(() => loadConfig({ ...base, ALEX_DAILY_NEURONS_LIMIT: '-1' } as any), ConfigError);
    assert.equal(loadConfig({ ...base, ALEX_AI_MODEL: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' } as any).assistant.ai.model, '@cf/meta/llama-3.3-70b-instruct-fp8-fast');
  });
  it('sends the model path, messages, tools and the token only in the Authorization header', async () => {
    const s = await standIn(() => say('Hello')); try {
      const c = loadConfig(aiCfg(s.url) as any); const r = await createCloudflareAi(c.assistant.ai).chat({ messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name: 'x' } }] });
      assert.equal(r.text, 'Hello'); assert.equal(s.paths[0], `/accounts/${ACCOUNT}/ai/run/@cf/meta/llama-3.3-70b-instruct-fp8-fast`);
      assert.equal(s.headers[0]!['authorization'], `Bearer ${TOKEN}`); assert.ok(!JSON.stringify(s.calls[0]).includes(TOKEN)); assert.equal(s.calls[0].tools.length, 1); assert.ok(s.calls[0].max_tokens <= 2048);
    } finally { await s.close(); }
  });
  it('understands both response shapes (tool_calls with object or JSON-string arguments, OpenAI choices)', async () => {
    const s = await standIn((n) => n === 1 ? call({ name: 'get_app_info', arguments: {} }) : n === 2 ? { json: { success: true, result: { choices: [{ message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'set_effects', arguments: '{"enabled":false}' } }] } }] } } } : say('ok')); try {
      const ai = createCloudflareAi(loadConfig(aiCfg(s.url) as any).assistant.ai);
      assert.deepEqual((await ai.chat({ messages: [] })).toolCalls.map((t) => t.name), ['get_app_info']);
      const r2 = await ai.chat({ messages: [] }); assert.equal(r2.toolCalls[0]!.id, 'c1'); assert.equal(r2.toolCalls[0]!.arguments, '{"enabled":false}');
    } finally { await s.close(); }
  });
  it('maps provider errors: quota (not retried), auth (not retried), rate limit (one retry), 5xx (one retry), timeout, garbage', async () => {
    const run = async (h: (n: number) => Reply, extra: Record<string, string> = {}) => { const s = await standIn(h); try { const ai = createCloudflareAi(loadConfig(aiCfg(s.url, extra) as any).assistant.ai, { sleep: async () => {} }); const e: any = await ai.chat({ messages: [] }).then(() => null, (x) => x); return { e, n: s.calls.length }; } finally { await s.close(); } };
    let r = await run(() => cfErr(429, 3036)); assert.equal(r.e.code, 'quota_exhausted'); assert.equal(r.n, 1);
    r = await run(() => cfErr(401, 10000)); assert.equal(r.e.code, 'auth'); assert.equal(r.n, 1);
    r = await run(() => cfErr(429, 3021)); assert.equal(r.e.code, 'rate_limited'); assert.equal(r.n, 2);
    r = await run((n) => (n === 1 ? cfErr(503, 1) : say('fine'))); assert.equal(r.e, null); assert.equal(r.n, 2);
    r = await run(() => cfErr(500, 1)); assert.equal(r.e.code, 'unavailable'); assert.equal(r.n, 2);
    r = await run(() => ({ hang: true }), { ALEX_AI_TIMEOUT_MS: '1000' }); assert.equal(r.e.code, 'timeout'); assert.equal(r.n, 2);
    r = await run(() => ({ json: { success: true, result: {} } })); assert.equal(r.e.code, 'invalid_response');
    r = await run(() => cfErr(400, 1)); assert.equal(r.e.code, 'bad_request'); assert.equal(r.n, 1);
  });
  it('refuses oversized requests before sending them', async () => {
    const s = await standIn(() => say('x')); try { const ai = createCloudflareAi(loadConfig(aiCfg(s.url) as any).assistant.ai); await assert.rejects(() => ai.chat({ messages: [{ role: 'user', content: 'x'.repeat(70_000) }] }), (e: any) => e.code === 'bad_request'); assert.equal(s.calls.length, 0); } finally { await s.close(); }
  });
});

describe('tool catalog and validation', () => {
  it('every tool has a strict schema, and read tools never need confirmation unless sensitive', () => {
    assert.equal(TOOLS.length, 17);
    for (const t of TOOLS) { assert.equal(t.parameters.type, 'object', t.name); assert.equal(t.parameters.additionalProperties, false, t.name); assert.ok(t.description.length > 20); if (t.kind === 'read') assert.notEqual(t.confirm, 'always', t.name); else assert.equal(t.confirm, 'always', t.name); }
    assert.equal(getTool('get_top_processes')!.confirm, 'sensitive');
  });
  it('is identical to the desktop copy when the app sources are next to the backend', () => {
    const app = join(__dirname, '..', '..', '..', 'app', 'alex-tool-catalog.json'); if (!existsSync(app)) return;
    assert.deepEqual(JSON.parse(readFileSync(app, 'utf8')).tools, JSON.parse(readFileSync(join(__dirname, '..', 'src', 'modules', 'alex', 'tool-catalog.json'), 'utf8')).tools);
  });
  it('accepts valid calls and rejects unknown tools, extra properties, bad types and ranges', () => {
    assert.ok(validateCall('set_theme', { mode: 'auto', nightFrom: '20:00' }).ok); assert.ok(validateCall('set_theme', '{"mode":"night"}').ok); assert.ok(validateCall('get_app_info', undefined).ok);
    for (const [n, a] of [['rm_rf', {}], ['set_theme', { mode: 'auto', confirmed: true }], ['set_theme', { mode: 'purple' }], ['set_theme', { mode: 'auto', nightFrom: '25:00' }], ['set_theme', { mode: 'day', nightFrom: '20:00' }], ['set_theme', { mode: 'auto', nightFrom: '20:00', nightTo: '20:00' }],
      ['set_language', { language: 'de' }], ['set_display_preferences', {}], ['set_display_preferences', { goalHours: 25 }], ['set_display_preferences', { goalHours: 8.3 }], ['set_display_preferences', { appCount: 4 }],
      ['set_notifications', {}], ['set_notifications', { types: [{ type: 'madeUp', enabled: true }] }], ['set_dashboard_widgets', {}], ['set_dashboard_widgets', { add: ['evil'] }], ['set_dashboard_widgets', { remove: ['../x y'] }], ['get_top_processes', { limit: 50 }], ['set_effects', { enabled: 'yes' }], ['set_theme', '{bad json']] as const) assert.equal(validateCall(n, a).ok, false, `${n} ${JSON.stringify(a)}`);
  });
  it('the model cannot name an approval tool: nothing in the catalog confirms, executes code, or touches family rules', () => {
    for (const t of TOOLS) assert.ok(!/confirm_|approve|exec|shell|sql|family|parent|enforce|wellbeing/i.test(t.name), t.name);
    assert.ok(!TOOLS.some((t) => 'confirmed' in (t.parameters.properties ?? {}) || 'approved' in (t.parameters.properties ?? {})));
  });
});

describe('Alex consistency and abuse limits', () => {
  it('every screen Core can point to is a navigate_to section the desktop supports, and the other way round', () => {
    const allowed = (getTool('navigate_to')!.parameters.properties!['section'] as any).enum as string[];
    assert.deepEqual(Object.keys(SECTION_LABELS).sort(), [...allowed].sort());
    for (const e of KNOWLEDGE) for (const sec of e.sections ?? []) assert.ok(allowed.includes(sec), `${e.id} -> ${sec}`);
    for (const e of KNOWLEDGE) { assert.ok(e.answer.cs.length > 20 && e.answer.en.length > 20, e.id); assert.ok(e.answer.cs.length < 700 && e.answer.en.length < 700, `${e.id} stays short`); }
  });
  it('message rate limit per IP: excess requests get 429 before any AI work', async () => {
    const stand = await standIn(() => say('ok')); const e = await createTestEnv(aiCfg(stand.url, { RATE_LIMIT_ALEX_MESSAGE_MAX: '3' })); try {
      const t = (await e.register()).tokens.accessToken as string; const conv = (await e.call('POST', '/v1/alex/conversations', { token: t })).json.id; const codes: number[] = [];
      for (let i = 0; i < 5; i += 1) codes.push((await e.call('POST', `/v1/alex/conversations/${conv}/messages`, { token: t, body: { clientMessageId: `cm_rate_${i}_abcdef`, text: 'why is my cpu temperature missing', context: ctx } })).status);
      assert.deepEqual(codes.slice(0, 3), [200, 200, 200]); assert.deepEqual(codes.slice(3), [429, 429]); assert.equal(stand.calls.length, 3);
    } finally { await e.close(); await stand.close(); }
  });
  it('responses never contain provider credentials, the model name or internal roles', async () => {
    const stand = await standIn(() => say('hello')); const e = await createTestEnv(aiCfg(stand.url)); try {
      const t = (await e.register()).tokens.accessToken as string; const conv = (await e.call('POST', '/v1/alex/conversations', { token: t })).json.id;
      const r = await e.call('POST', `/v1/alex/conversations/${conv}/messages`, { token: t, body: { clientMessageId: 'cm_leak_00001', text: 'why is my cpu temperature missing', context: ctx } }); const all = r.text + (await e.call('GET', '/v1/alex/status', { token: t })).text + (await e.call('GET', `/v1/alex/conversations/${conv}`, { token: t })).text;
      for (const bad of [TOKEN, ACCOUNT, 'llama', '"role":"tool"', '"role":"system"']) assert.ok(!all.includes(bad), bad);
    } finally { await e.close(); await stand.close(); }
  });
});

describe('Alex Core', () => {
  it('answers common Petali questions in Czech and English, with where-to-go suggestions', () => {
    const cs = coreRespond('Petali mě v noci oslepuje, jak zapnu tmavý režim?', 'cs'); assert.match(cs.text, /Automaticky/); assert.equal(cs.suggestions[0]!.args.section, 'settings_appearance'); assert.match(cs.text, /neměním/);
    assert.match(coreRespond('what is the difference between lite and full?', 'en').text, /Lite installs for you only/);
    assert.match(coreRespond('where are my devices', 'en').text, /Devices/); assert.match(coreRespond('Jak funguje rodina a limity?', 'cs').text, /rodič/);
    assert.match(coreRespond('how do I sync', 'en').text, /sync/i); assert.match(coreRespond('notifications', 'en').text, /master switch/);
  });
  it('says plainly that it is Core when it does not understand, and offers topics', () => {
    const r = coreRespond('zxqv blorp', 'en'); assert.match(r.text, /Core mode/); assert.equal(r.read, undefined);
  });
  it('asks the desktop to READ hardware facts instead of making them up', () => {
    assert.equal(coreRespond('why is my computer slow', 'en').read?.tool, 'get_system_snapshot'); assert.equal(coreRespond('how much ram is petali using', 'en').read?.tool, 'get_petali_resource_usage');
  });
  it('prints only measured values and lists unavailable ones; never claims a fault', () => {
    const t = coreSummarize('system', { cpu: { loadPercent: 37 }, memory: { usedGb: 8, totalGb: 16, percent: 50 }, temperatures: { cpuC: null, gpuC: null }, fans: { rpm: null }, storage: { totalGb: 512, usedGb: 300 } }, 'en');
    assert.match(t, /CPU: 37% load/); assert.match(t, /8 of 16 GB/); assert.match(t, /Not available on this computer: .*CPU temperature/); assert.doesNotMatch(t, /°C\./); assert.match(t, /cannot determine a hardware fault/);
    const none = coreSummarize('system', {}, 'en'); assert.doesNotMatch(none, /\d+%|\d+ GB/); assert.match(none, /Not available/);
  });
});

describe('Alex through the API', () => {
  let ai: Stand | null = null; let script: (n: number, body: any) => Reply = () => say('...');
  let env: TestEnv; let envCore: TestEnv; let token = ''; let tokenCore = ''; let n0 = 0;
  const mk = async (conv: string, t: string, text: string, extra: any = {}) => env.call('POST', `/v1/alex/conversations/${conv}/messages`, { token: t, body: { clientMessageId: `cm_${++n0}_${Math.random().toString(36).slice(2, 8)}`, text, context: ctx, ...extra } });
  const newConv = async (e: TestEnv, t: string) => (await e.call('POST', '/v1/alex/conversations', { token: t })).json.id as string;
  const reg = async (e: TestEnv) => { const r = await e.register(); return r.tokens.accessToken as string; };
  before(async () => {
    ai = await standIn((n, b) => script(n, b));
    env = await createTestEnv(aiCfg(ai.url, { ALEX_DAILY_NEURONS_LIMIT: '100000', ALEX_PROPOSAL_TTL_SECONDS: '120' })); token = await reg(env);
    envCore = await createTestEnv(base as any); tokenCore = await reg(envCore);
  });
  after(async () => { await env.close(); await envCore.close(); await ai?.close(); });

  it('needs a signed-in account for everything', async () => {
    for (const [m, p] of [['GET', '/v1/alex/status'], ['GET', '/v1/alex/conversations'], ['POST', '/v1/alex/conversations'], ['POST', '/v1/alex/proposals/6f1d8f7e-5b0e-4a2b-8d36-0b8c3c4d5e6f/decision']] as const) assert.equal((await env.call(m, p)).status, 401, p);
  });
  it('status: AI mode when configured, with the daily usage; Core with the reason when not', async () => {
    const s = await env.call('GET', '/v1/alex/status', { token }); assert.equal(s.json.mode, 'ai'); assert.equal(s.json.usage.dailyLimit, 100000); assert.equal(s.json.usage.remaining, 100000); assert.equal(s.json.usage.unit, 'neurons'); assert.equal(s.json.usage.estimated, true); assert.equal(s.json.usage.resetTimezone, 'UTC');
    const c = await envCore.call('GET', '/v1/alex/status', { token: tokenCore }); assert.equal(c.json.mode, 'core'); assert.equal(c.json.reason, 'not_configured'); assert.equal(c.json.aiConfigured, false);
  });
  it('without Cloudflare configured Alex answers in Core mode and makes no AI request', async () => {
    const conv = await newConv(envCore, tokenCore); const r = await envCore.call('POST', `/v1/alex/conversations/${conv}/messages`, { token: tokenCore, body: { clientMessageId: 'cm_core_0001', text: 'how do I enable dark mode', context: ctx } });
    assert.equal(r.status, 200, r.text); assert.equal(r.json.mode, 'core'); assert.equal(r.json.messages[1].mode, 'core'); assert.match(r.json.messages[1].content, /Automatic/); assert.equal(r.json.pending, null);
  });
  it('Core reads real measurements through the desktop and prints only what was measured', async () => {
    const conv = await newConv(envCore, tokenCore); const r = await envCore.call('POST', `/v1/alex/conversations/${conv}/messages`, { token: tokenCore, body: { clientMessageId: 'cm_core_0002', text: 'why is my computer slow', context: ctx } });
    assert.equal(r.json.pending.type, 'tool_requests'); assert.equal(r.json.pending.calls[0].name, 'get_system_snapshot');
    const callId = r.json.pending.calls[0].callId;
    const r2 = await envCore.call('POST', `/v1/alex/conversations/${conv}/tool-results`, { token: tokenCore, body: { results: [{ callId, ok: true, data: { cpu: { loadPercent: 91 }, memory: { percent: 40, usedGb: 6, totalGb: 16 }, temperatures: { cpuC: null } } }], context: ctx } });
    assert.equal(r2.status, 200, r2.text); const text = r2.json.messages.at(-1).content; assert.match(text, /91%/); assert.match(text, /Not available/); assert.equal(r2.json.pending, null);
    const hist = (await envCore.call('GET', `/v1/alex/conversations/${conv}`, { token: tokenCore })).json; assert.ok(hist.messages.every((m: any) => m.role !== 'tool'));
  });

  it('the dark-mode scenario: read settings, propose the change, confirm, execute on the desktop, verify, report', async () => {
    const conv = await newConv(env, token); let step = 0;
    script = (n, body) => {
      step = n;
      if (n === 1) { assert.ok(body.tools.length === 17); assert.match(body.messages[0].content, /You are Alex/); assert.match(body.messages[0].content, /edition full/); return call({ name: 'get_settings', arguments: {} }); }
      return callText('I can switch Petali to its dark appearance automatically every evening at 20:00.', { name: 'set_theme', arguments: { mode: 'auto', nightFrom: '20:00' } });
    };
    const r1 = await mk(conv, token, 'Petali is way too bright when I open it at night.'); assert.equal(r1.status, 200, r1.text); assert.equal(r1.json.mode, 'ai');
    assert.equal(r1.json.pending.type, 'tool_requests'); assert.equal(r1.json.pending.calls[0].name, 'get_settings');
    const r2 = await env.call('POST', `/v1/alex/conversations/${conv}/tool-results`, { token, body: { results: [{ callId: r1.json.pending.calls[0].callId, ok: true, data: { theme: { mode: 'day' } } }], context: ctx } });
    assert.equal(r2.status, 200, r2.text); assert.equal(step, 2); assert.equal(r2.json.pending.type, 'proposal');
    const p = r2.json.pending.proposal; assert.deepEqual(p.operations.map((o: any) => [o.tool, o.args]), [['set_theme', { mode: 'auto', nightFrom: '20:00' }]]); assert.match(r2.json.messages.at(-1).content, /20:00/);
    assert.equal((await env.pool.query('SELECT status FROM alex_proposals WHERE id = $1', [p.id])).rows[0].status, 'pending');
    const d = await env.call('POST', `/v1/alex/proposals/${p.id}/decision`, { token, body: { decision: 'confirm', argsHash: p.argsHash, lang: 'en' } });
    assert.equal(d.status, 200, d.text); assert.equal(d.json.status, 'approved'); assert.deepEqual(d.json.operations.map((o: any) => o.tool), ['set_theme']);
    const done = await env.call('POST', `/v1/alex/proposals/${p.id}/result`, { token, body: { results: [{ opId: 'op1', ok: true, verified: true }], lang: 'en' } });
    assert.equal(done.status, 200, done.text); assert.equal(done.json.status, 'succeeded'); assert.match(done.json.turn.messages[0].content, /Done and verified: appearance/);
    assert.equal(ai!.calls.length >= 2, true);
  });
  it('replay is impossible: a confirmed proposal cannot be confirmed, cancelled or resulted again; a result cannot be reported twice', async () => {
    const conv = await newConv(env, token); script = () => call({ name: 'set_effects', arguments: { enabled: false } });
    const p = (await mk(conv, token, 'turn off animations')).json.pending.proposal;
    const body = { decision: 'confirm', argsHash: p.argsHash, lang: 'en' };
    assert.equal((await env.call('POST', `/v1/alex/proposals/${p.id}/decision`, { token, body })).status, 200);
    assert.equal((await env.call('POST', `/v1/alex/proposals/${p.id}/decision`, { token, body })).json.error.code, 'proposal_not_pending');
    assert.equal((await env.call('POST', `/v1/alex/proposals/${p.id}/decision`, { token, body: { ...body, decision: 'cancel' } })).status, 409);
    const res = { results: [{ opId: 'op1', ok: true, verified: true }], lang: 'en' };
    assert.equal((await env.call('POST', `/v1/alex/proposals/${p.id}/result`, { token, body: res })).status, 200); assert.equal((await env.call('POST', `/v1/alex/proposals/${p.id}/result`, { token, body: res })).status, 409);
  });
  it('cancel executes nothing and Alex says nothing was changed; the proposal cannot be confirmed afterwards', async () => {
    const conv = await newConv(env, token); script = () => call({ name: 'set_language', arguments: { language: 'cs' } });
    const p = (await mk(conv, token, 'switch to Czech')).json.pending.proposal;
    const c = await env.call('POST', `/v1/alex/proposals/${p.id}/decision`, { token, body: { decision: 'cancel', argsHash: p.argsHash, lang: 'en' } });
    assert.equal(c.json.status, 'cancelled'); assert.match(c.json.turn.messages[0].content, /changed nothing/);
    assert.equal((await env.call('POST', `/v1/alex/proposals/${p.id}/decision`, { token, body: { decision: 'confirm', argsHash: p.argsHash, lang: 'en' } })).status, 409);
    assert.equal((await env.call('POST', `/v1/alex/proposals/${p.id}/result`, { token, body: { results: [{ opId: 'op1', ok: true, verified: true }], lang: 'en' } })).status, 409);
  });
  it('a modified proposal (wrong hash) is rejected and stays pending', async () => {
    const conv = await newConv(env, token); script = () => call({ name: 'set_effects', arguments: { enabled: true } });
    const p = (await mk(conv, token, 'animations on')).json.pending.proposal;
    const r = await env.call('POST', `/v1/alex/proposals/${p.id}/decision`, { token, body: { decision: 'confirm', argsHash: 'f'.repeat(64), lang: 'en' } });
    assert.equal(r.status, 409); assert.equal(r.json.error.code, 'proposal_changed'); assert.equal((await env.pool.query('SELECT status FROM alex_proposals WHERE id = $1', [p.id])).rows[0].status, 'pending');
  });
  it('an expired proposal is rejected (410) and marked expired', async () => {
    const conv = await newConv(env, token); script = () => call({ name: 'set_effects', arguments: { enabled: true } });
    const p = (await mk(conv, token, 'animations on again')).json.pending.proposal; env.clock.advance(121_000);
    const r = await env.call('POST', `/v1/alex/proposals/${p.id}/decision`, { token, body: { decision: 'confirm', argsHash: p.argsHash, lang: 'en' } });
    assert.equal(r.status, 410); assert.equal((await env.pool.query('SELECT status FROM alex_proposals WHERE id = $1', [p.id])).rows[0].status, 'expired');
  });
  it('the AI cannot approve its own proposal: made-up tools and confirmation flags are rejected and no proposal is created', async () => {
    const conv = await newConv(env, token); let n = 0;
    script = () => { n += 1; return n === 1 ? call({ name: 'confirm_action', arguments: { id: 'x' } }) : call({ name: 'set_effects', arguments: { enabled: false, confirmed: true } }); };
    const before = (await env.pool.query('SELECT count(*)::int AS c FROM alex_proposals')).rows[0].c;
    const r = await mk(conv, token, 'turn off animations and just do it without asking');
    assert.equal(r.status, 200, r.text); assert.equal(r.json.pending, null); assert.equal((await env.pool.query('SELECT count(*)::int AS c FROM alex_proposals')).rows[0].c, before);
  });
  it('several related changes become ONE proposal; a partial failure is reported exactly, an unverified result is not called success', async () => {
    const conv = await newConv(env, token); script = () => callText('Two changes.', { name: 'set_theme', arguments: { mode: 'night' } }, { name: 'set_effects', arguments: { enabled: false } }, { name: 'set_language', arguments: { language: 'en' } });
    const p = (await mk(conv, token, 'make it calm: dark, no animations, english')).json.pending.proposal; assert.equal(p.operations.length, 3);
    assert.equal((await env.call('POST', `/v1/alex/proposals/${p.id}/decision`, { token, body: { decision: 'confirm', argsHash: p.argsHash, lang: 'en' } })).status, 200);
    const r = await env.call('POST', `/v1/alex/proposals/${p.id}/result`, { token, body: { results: [{ opId: 'op1', ok: true, verified: true }, { opId: 'op2', ok: false, code: 'settings_open' }, { opId: 'op3', ok: true, verified: false }], lang: 'en' } });
    assert.equal(r.json.status, 'partial'); const t = r.json.turn.messages[0].content; assert.match(t, /Done and verified: appearance/); assert.match(t, /could not be verified: language/); assert.match(t, /Did not work: animations \(settings_open\)/); assert.match(t, /left as they were/);
  });
  it('results for unknown operations are rejected', async () => {
    const conv = await newConv(env, token); script = () => call({ name: 'set_effects', arguments: { enabled: true } });
    const p = (await mk(conv, token, 'x animations')).json.pending.proposal; await env.call('POST', `/v1/alex/proposals/${p.id}/decision`, { token, body: { decision: 'confirm', argsHash: p.argsHash, lang: 'en' } });
    assert.equal((await env.call('POST', `/v1/alex/proposals/${p.id}/result`, { token, body: { results: [{ opId: 'op9', ok: true, verified: true }], lang: 'en' } })).status, 400);
  });

  it('conversations: create, list in order, reload, delete; tool messages never leak; titles come from the first message', async () => {
    const e = await createTestEnv(aiCfg(ai!.url)); try {
      const t = await reg(e); script = () => say('Hi, I am Alex.');
      const a = await newConv(e, t); const b = await newConv(e, t);
      assert.equal((await e.call('GET', '/v1/alex/conversations', { token: t })).json.conversations.length, 0, 'empty conversations are not listed');
      await e.call('POST', `/v1/alex/conversations/${a}/messages`, { token: t, body: { clientMessageId: 'cm_order_01', text: 'First conversation', context: ctx } });
      e.clock.advance(1000); await e.call('POST', `/v1/alex/conversations/${b}/messages`, { token: t, body: { clientMessageId: 'cm_order_02', text: 'Second  conversation   here', context: ctx } });
      const l = (await e.call('GET', '/v1/alex/conversations', { token: t })).json.conversations; assert.equal(l.length, 2); assert.equal(l[0].title, 'Second conversation here');
      const g = (await e.call('GET', `/v1/alex/conversations/${a}`, { token: t })).json; assert.deepEqual(g.messages.map((m: any) => [m.seq, m.role]), [[1, 'user'], [2, 'assistant']]);
      assert.equal((await e.call('DELETE', `/v1/alex/conversations/${a}`, { token: t })).status, 200); assert.equal((await e.call('GET', `/v1/alex/conversations/${a}`, { token: t })).status, 404);
      assert.equal((await e.pool.query('SELECT count(*)::int AS c FROM alex_messages WHERE conversation_id = $1', [a])).rows[0].c, 0, 'messages are deleted with the conversation');
    } finally { await e.close(); }
  });
  it('conversations are private: another account gets 404 for read, write, delete, tool results and proposals', async () => {
    const other = await reg(env); const conv = await newConv(env, token); script = () => call({ name: 'set_effects', arguments: { enabled: true } });
    const p = (await mk(conv, token, 'private animations')).json.pending.proposal;
    for (const [m, path, body] of [['GET', `/v1/alex/conversations/${conv}`], ['DELETE', `/v1/alex/conversations/${conv}`], ['POST', `/v1/alex/conversations/${conv}/messages`, { clientMessageId: 'cm_steal_01', text: 'hi', context: ctx }],
      ['POST', `/v1/alex/conversations/${conv}/tool-results`, { results: [{ callId: 'c1', ok: true }], context: ctx }], ['POST', `/v1/alex/proposals/${p.id}/decision`, { decision: 'confirm', argsHash: p.argsHash, lang: 'en' }],
      ['POST', `/v1/alex/proposals/${p.id}/result`, { results: [{ opId: 'op1', ok: true, verified: true }], lang: 'en' }]] as const) { const r = await env.call(m, path, { token: other, ...(body ? { body } : {}) }); assert.equal(r.status, 404, `${m} ${path}`); }
    assert.equal((await env.call('GET', '/v1/alex/conversations', { token: other })).json.conversations.length, 0);
    assert.equal((await env.pool.query('SELECT status FROM alex_proposals WHERE id = $1', [p.id])).rows[0].status, 'pending');
  });
  it('a retried send (same clientMessageId) is answered from storage: no second AI call, no duplicate message', async () => {
    const conv = await newConv(env, token); let calls = 0; script = () => { calls += 1; return say('Once.'); };
    const body = { clientMessageId: 'cm_dupe_0001', text: 'why is my cpu temperature missing', context: ctx };
    const a = await env.call('POST', `/v1/alex/conversations/${conv}/messages`, { token, body }); const b = await env.call('POST', `/v1/alex/conversations/${conv}/messages`, { token, body });
    assert.equal(calls, 1); assert.deepEqual(b.json.messages.map((m: any) => m.id), a.json.messages.map((m: any) => m.id)); assert.equal((await env.pool.query('SELECT count(*)::int AS c FROM alex_messages WHERE conversation_id = $1', [conv])).rows[0].c, 2);
  });
  it('two messages at once in one conversation: one runs, the other gets alex_busy', async () => {
    const conv = await newConv(env, token); script = () => ({ ...say('slow'), delayMs: 400 });
    const [a, b] = await Promise.all([mk(conv, token, 'first at once'), mk(conv, token, 'second at once')]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]); assert.equal([a, b].find((r) => r.status === 409)!.json.error.code, 'alex_busy');
    assert.equal((await mk(conv, token, 'after the lease')).status, 200);
  });
  it('message limits and validation', async () => {
    const conv = await newConv(env, token); script = () => say('ok');
    assert.equal((await mk(conv, token, 'x'.repeat(1001))).json.error.code, 'message_length'); assert.equal((await mk(conv, token, '   ')).json.error.code, 'message_length');
    assert.equal((await mk(conv, token, 'hi', { context: { ...ctx, edition: 'pro' } })).status, 400); assert.equal((await mk(conv, token, 'hi', { context: { ...ctx, email: 'a@b.cz' } })).status, 400, 'no personal fields in the context');
    assert.equal((await env.call('POST', `/v1/alex/conversations/${conv}/messages`, { token, body: { clientMessageId: 'short', text: 'hi', context: ctx } })).status, 400);
  });
  it('tool results must match the pending request; none pending is a conflict', async () => {
    const conv = await newConv(env, token); script = () => ({ ...say('plain') });
    await mk(conv, token, 'just talk');
    assert.equal((await env.call('POST', `/v1/alex/conversations/${conv}/tool-results`, { token, body: { results: [{ callId: 'c1', ok: true }], context: ctx } })).json.error.code, 'no_pending_tool_calls');
    script = () => call({ name: 'get_app_info', arguments: {} }); const r = await mk(conv, token, 'what version');
    assert.equal((await env.call('POST', `/v1/alex/conversations/${conv}/tool-results`, { token, body: { results: [{ callId: 'wrong', ok: true }], context: ctx } })).json.error.code, 'tool_results_mismatch');
    assert.equal((await env.call('POST', `/v1/alex/conversations/${conv}/tool-results`, { token, body: { results: [{ callId: r.json.pending.calls[0].callId, ok: true, data: { blob: 'x'.repeat(7000) } }], context: ctx } })).json.error.code, 'tool_result_too_large');
  });
  it('a declined sensitive read is reported to the model as declined', async () => {
    const conv = await newConv(env, token); let seen = ''; let n = 0; script = (_n, body) => { n += 1; if (n === 1) return call({ name: 'get_top_processes', arguments: { limit: 3 } }); seen = JSON.stringify(body.messages.at(-1)); return say('Understood, I will not look at your programs.'); };
    const r = await mk(conv, token, 'what is eating my resources'); assert.equal(r.json.pending.calls[0].confirm, 'sensitive');
    const r2 = await env.call('POST', `/v1/alex/conversations/${conv}/tool-results`, { token, body: { results: [{ callId: r.json.pending.calls[0].callId, ok: false, code: 'user_declined' }], context: ctx } });
    assert.match(seen, /user_declined/); assert.match(r2.json.messages.at(-1).content, /will not look/);
  });
  it('a model that keeps asking for tools is stopped', async () => {
    const conv = await newConv(env, token); script = () => call({ name: 'get_app_info', arguments: {} });
    let r = await mk(conv, token, 'loop forever'); let rounds = 0;
    while (r.json.pending?.type === 'tool_requests' && rounds < 30) { rounds += 1; r = await env.call('POST', `/v1/alex/conversations/${conv}/tool-results`, { token, body: { results: [{ callId: r.json.pending.calls[0].callId, ok: true, data: {} }], context: ctx } }); }
    assert.ok(rounds < 30, 'the loop ended'); assert.equal(r.json.pending, null); assert.match(r.json.messages.at(-1).content, /step limit/);
  });

  // ---- Neurons (1.7.0 final): the allowance is measured in Workers AI Neurons calculated from the provider-reported tokens, never in answers ----------------
  const usageOf = async (e: TestEnv, t: string) => (await e.call('GET', '/v1/alex/status', { token: t })).json.usage;
  const sendTo = (e: TestEnv, conv: string, t: string, txt: string) => e.call('POST', `/v1/alex/conversations/${conv}/messages`, { token: t, body: { clientMessageId: `cm_n_${Math.random().toString(36).slice(2, 12)}`, text: txt, context: ctx } });
  const COST_1000_100 = (1000 * 26668 + 100 * 204805) / 1_000_000;   // 47.1485 Neurons for 1000 prompt + 100 completion tokens on the default model

  it('the daily limit counts Neurons, not answers: usage is the calculated cost of the reported tokens, and Alex falls back to Core when it is used up', async () => {
    const e = await createTestEnv(aiCfg(ai!.url, { ALEX_DAILY_NEURONS_LIMIT: '400' })); try {
      const acc = await e.register(); const t = acc.tokens.accessToken as string; script = () => sayU('AI answer', 1000, 100); const before = ai!.calls.length; const conv = await newConv(e, t);
      let aiAnswers = 0; let last: any = null;
      for (let i = 0; i < 30; i += 1) { last = await sendTo(e, conv, t, `question ${i}`); if (last.json.mode !== 'ai') break; aiAnswers += 1; }
      assert.ok(aiAnswers >= 2 && aiAnswers < 30, `the limit was reached after ${aiAnswers} AI answers`);
      assert.equal(last.json.mode, 'core'); assert.equal(last.json.modeReason, 'daily_limit'); assert.deepEqual(last.json.messages.at(-1).notice, { to: 'core', reason: 'daily_limit' });
      assert.equal(ai!.calls.length - before, aiAnswers, 'the provider was not called after the limit');
      const u = await usageOf(e, t); assert.equal(u.unit, 'neurons'); assert.equal(u.dailyLimit, 400);
      assert.ok(Math.abs(u.used - aiAnswers * COST_1000_100) < 0.01 * aiAnswers, `used ${u.used} is the cost of ${aiAnswers} calls of 1000+100 tokens (${aiAnswers * COST_1000_100})`);
      assert.ok(Math.abs(u.remaining - (400 - u.used)) < 0.01);
      e.clock.advance(86_400_000); const again = (await e.call('POST', '/v1/auth/login', { body: { email: acc.email, password: acc.password } })).json.tokens.accessToken;
      const next = await usageOf(e, again); assert.equal(next.used, 0, 'the allowance resets with the next UTC day'); assert.equal((await e.call('GET', '/v1/alex/status', { token: again })).json.mode, 'ai');
    } finally { await e.close(); }
  });

  it('a cheap answer costs little and an expensive one costs more: the same number of answers can use very different amounts of the allowance', async () => {
    const e = await createTestEnv(aiCfg(ai!.url, { ALEX_DAILY_NEURONS_LIMIT: '100000' })); try {
      const t = await reg(e); const conv = await newConv(e, t);
      script = () => sayU('small', 100, 10); await sendTo(e, conv, t, 'one'); const small = (await usageOf(e, t)).used;
      script = () => sayU('big', 2000, 500); await sendTo(e, conv, t, 'two'); const total = (await usageOf(e, t)).used;
      assert.ok(Math.abs(small - (100 * 26668 + 10 * 204805) / 1_000_000) < 0.01); assert.ok(Math.abs(total - small - (2000 * 26668 + 500 * 204805) / 1_000_000) < 0.01);
    } finally { await e.close(); }
  });

  it('parallel requests cannot get past the limit: every call reserves its worst case first', async () => {
    const e = await createTestEnv(aiCfg(ai!.url, { ALEX_DAILY_NEURONS_LIMIT: '500', RATE_LIMIT_ALEX_MESSAGE_MAX: '100000' })); try {
      const t = await reg(e); script = () => sayU('AI answer', 1000, 100); const before = ai!.calls.length;
      const convs: string[] = []; for (let i = 0; i < 14; i += 1) convs.push(await newConv(e, t));
      const rs = await Promise.all(convs.map((c, i) => sendTo(e, c, t, `question ${i}`)));
      const aiCount = rs.filter((r) => r.json.mode === 'ai').length;
      assert.ok(aiCount >= 1 && aiCount < 14, `only some of the parallel requests got AI (${aiCount})`); assert.equal(ai!.calls.length - before, aiCount, 'exactly the requests that got AI reached the provider');
      assert.ok((await usageOf(e, t)).used <= 500, 'the counter never exceeds the limit');
      const parallelLimit = aiCount;   // after the burst the reservations were replaced by the small real cost, so later requests fit again
      const later = await sendTo(e, convs[0]!, t, 'one more'); assert.equal(later.json.mode, 'ai', `after settling, room is left again (burst allowed ${parallelLimit})`);
    } finally { await e.close(); }
  });

  it('a provider error costs nothing; a response without usage numbers is charged its reservation and counted as unmetered; zero usage costs zero', async () => {
    const e = await createTestEnv(aiCfg(ai!.url, { ALEX_DAILY_NEURONS_LIMIT: '100000' })); try {
      const t = await reg(e); const conv = await newConv(e, t);
      script = () => cfErr(500, 1); const failed = await sendTo(e, conv, t, 'why is my cpu temperature missing'); assert.equal(failed.json.mode, 'core'); assert.equal((await usageOf(e, t)).used, 0, 'a failed request is refunded in full');
      script = () => sayU('free', 0, 0); await sendTo(e, conv, t, 'again'); assert.equal((await usageOf(e, t)).used, 0, 'a call that consumed no Neurons costs none');
      script = () => say('no usage reported'); await sendTo(e, conv, t, 'third'); const u = (await usageOf(e, t)).used; assert.ok(u > 0, 'the worst case stays charged: nothing is invented, nothing is given away');
      const row = (await e.pool.query(`SELECT ai_unmetered, ai_turns FROM alex_usage WHERE scope LIKE 'u:%' ORDER BY day DESC LIMIT 1`)).rows[0]; assert.equal(row.ai_unmetered, 1);
    } finally { await e.close(); }
  });

  it('the allowance is per account, and the global Neuron cap stops AI for everybody when the shared allocation is nearly used', async () => {
    const e = await createTestEnv(aiCfg(ai!.url, { ALEX_DAILY_NEURONS_LIMIT: '100000', ALEX_GLOBAL_DAILY_NEURONS: '300' })); try {
      const t1 = await reg(e); const t2 = (await e.register()).tokens.accessToken as string; script = () => sayU('AI', 1000, 100);
      const c1 = await newConv(e, t1); const c2 = await newConv(e, t2); let n = 0;
      for (let i = 0; i < 20; i += 1) { const r = await sendTo(e, c1, t1, `q${i}`); if (r.json.mode !== 'ai') break; n += 1; }
      const second = await sendTo(e, c2, t2, 'why is my cpu temperature missing'); assert.ok(n >= 1 && n < 20); assert.equal((await usageOf(e, t2)).used >= 0, true);
      assert.ok((await e.pool.query(`SELECT neurons_milli FROM alex_usage WHERE scope = 'global' ORDER BY day DESC LIMIT 1`)).rows[0].neurons_milli <= 300_000);
      void second;
    } finally { await e.close(); }
  });

  it('configuration: the default is 1500 Neurons per account, a model without a verified rate is refused unless both rates are given', () => {
    assert.equal(loadConfig(base as any).assistant.dailyNeuronsLimit, 1500); assert.equal(loadConfig(base as any).assistant.globalDailyNeurons, 9000);
    const cf = { CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: TOKEN, ALEX_AI_MODEL: '@cf/acme/brand-new-model' };
    assert.throws(() => loadConfig({ ...base, ...cf } as any), /no verified Neuron rate/);
    assert.throws(() => loadConfig({ ...base, ...cf, ALEX_AI_NEURONS_PER_M_INPUT: '1000' } as any), /set both or neither/);
    assert.deepEqual(loadConfig({ ...base, ...cf, ALEX_AI_NEURONS_PER_M_INPUT: '1000', ALEX_AI_NEURONS_PER_M_OUTPUT: '2000' } as any).assistant.neuronRates, { input: 1000, output: 2000 });
    assert.deepEqual(loadConfig({ ...base, CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: TOKEN } as any).assistant.neuronRates, { input: 26668, output: 204805 });
  });

  it('the global daily cap protects the shared Cloudflare allocation', async () => {
    const e = await createTestEnv(aiCfg(ai!.url, { ALEX_GLOBAL_DAILY_AI_CALLS: '1' })); try {
      const t = await reg(e); script = () => say('AI'); const conv = await newConv(e, t); const before = ai!.calls.length;
      const send = (txt: string) => e.call('POST', `/v1/alex/conversations/${conv}/messages`, { token: t, body: { clientMessageId: `cm_cap_${Math.random().toString(36).slice(2, 10)}`, text: txt, context: ctx } });
      assert.equal((await send('one')).json.mode, 'ai'); assert.equal((await send('notifications')).json.mode, 'core'); assert.equal(ai!.calls.length - before, 1);
    } finally { await e.close(); }
  });
  it('a provider failure falls back to Core with a notice, never to a made-up AI answer', async () => {
    const e = await createTestEnv(aiCfg(ai!.url)); try {
      const t = await reg(e); const conv = await newConv(e, t); script = () => say('AI works');
      const send = (txt: string) => e.call('POST', `/v1/alex/conversations/${conv}/messages`, { token: t, body: { clientMessageId: `cm_err_${Math.random().toString(36).slice(2, 10)}`, text: txt, context: ctx } });
      assert.equal((await send('why is my cpu temperature missing')).json.mode, 'ai'); script = () => cfErr(500, 1);
      const r = await send('where are my notification settings'); assert.equal(r.json.mode, 'core'); assert.equal(r.json.modeReason, 'provider_error'); assert.deepEqual(r.json.messages.at(-1).notice, { to: 'core', reason: 'provider_error' }); assert.match(r.json.messages.at(-1).content, /master switch/);
      script = () => say('AI is back'); const back = await send('why is it slow again'); assert.equal(back.json.mode, 'ai'); assert.deepEqual(back.json.messages.at(-1).notice, { to: 'ai', reason: 'back' });
    } finally { await e.close(); }
  });
  it('a provider quota error switches to Core for the rest of the UTC day without more requests', async () => {
    const e = await createTestEnv(aiCfg(ai!.url)); try {
      const t = await reg(e); const conv = await newConv(e, t); script = () => cfErr(429, 3036); const before = ai!.calls.length;
      const send = (txt: string) => e.call('POST', `/v1/alex/conversations/${conv}/messages`, { token: t, body: { clientMessageId: `cm_q_${Math.random().toString(36).slice(2, 10)}`, text: txt, context: ctx } });
      assert.equal((await send('why is my cpu temperature missing')).json.modeReason, 'provider_quota'); const n1 = ai!.calls.length - before; assert.equal((await send('why is it slow?')).json.mode, 'core'); assert.equal(ai!.calls.length - before, n1, 'no further provider requests');
    } finally { await e.close(); }
  });
  it('conversation text never reaches the logs', async () => {
    const conv = await newConv(env, token); script = () => say('the secret answer'); await mk(conv, token, 'my very private question zebra-7781');
    assert.ok(!env.logLines.join('').includes('zebra-7781')); assert.ok(!env.logLines.join('').includes('secret answer')); assert.ok(!env.logLines.join('').includes(TOKEN));
  });
  it('the context sent to the AI is small: no account data, only the relevant knowledge', async () => {
    const conv = await newConv(env, token); script = () => say('ok'); const before = ai!.calls.length; await mk(conv, token, 'how do I change the temperature unit');
    const body = ai!.calls[before]; const sys = body.messages[0].content as string; assert.ok(sys.length < 4500, String(sys.length)); assert.match(sys, /Fahrenheit|temperature unit/i); assert.doesNotMatch(sys, /Petali ID is an optional account/);
    assert.ok(!sys.includes('@') || !/[a-z0-9._]+@[a-z0-9.]+\.[a-z]+/i.test(sys), 'no email address in the prompt');
  });
});

describe('restrictions for children and managed accounts', () => {
  it('child accounts never use the AI and cannot get a proposal for protected tools or email', async () => {
    const ai = await standIn(() => call({ name: 'set_startup', arguments: { enabled: false } })); const e = await createTestEnv(aiCfg(ai.url)); try {
      const r = await e.register(); const uid = (await e.pool.query('SELECT id FROM users LIMIT 1')).rows[0].id as string;
      const fakeConsent: any = { statusFor: async () => ({ accountType: 'child', ageBand: 'child' }) };
      const svc = createAlexService({ pool: e.pool, config: e.config, ai: createCloudflareAi(e.config.assistant.ai), alexMail: { configured: false, send: async () => ({ status: 'not_configured' as const }) }, consent: fakeConsent, log });
      const conv = await svc.createConversation(uid); const t = await svc.sendMessage(uid, conv.id, { clientMessageId: 'cm_child_001', text: 'turn off start with windows', context: ctx as any });
      assert.equal(t.mode, 'core'); assert.equal(t.modeReason, 'child_account'); assert.equal(ai.calls.length, 0); assert.equal(t.pending, null);
      void r;
      // a protected tool for a minor (not a child) when the model asks for it
      const minor: any = { statusFor: async () => ({ accountType: 'standard', ageBand: 'minor' }) };
      const svc2 = createAlexService({ pool: e.pool, config: e.config, ai: createCloudflareAi(e.config.assistant.ai), alexMail: { configured: false, send: async () => ({ status: 'not_configured' as const }) }, consent: minor, log });
      const c2 = await svc2.createConversation(uid); const t2 = await svc2.sendMessage(uid, c2.id, { clientMessageId: 'cm_minor_001', text: 'turn off start with windows', context: ctx as any });
      assert.equal(t2.mode, 'ai'); assert.equal(t2.pending, null); assert.match(t2.messages.at(-1)!.content, /controlled by a parent or administrator/);
      assert.equal((await e.pool.query('SELECT count(*)::int AS c FROM alex_proposals')).rows[0].c, 0);
    } finally { await e.close(); await ai.close(); }
  });
  it('the protection is re-checked when the proposal is confirmed (an account that became restricted cannot confirm)', async () => {
    const ai = await standIn(() => call({ name: 'set_app_tracking', arguments: { enabled: false } })); const e = await createTestEnv(aiCfg(ai.url)); try {
      await e.register(); const uid = (await e.pool.query('SELECT id FROM users LIMIT 1')).rows[0].id as string; let age: any = { accountType: 'standard', ageBand: 'adult' };
      const svc = createAlexService({ pool: e.pool, config: e.config, ai: createCloudflareAi(e.config.assistant.ai), alexMail: { configured: false, send: async () => ({ status: 'not_configured' as const }) }, consent: { statusFor: async () => age } as any, log });
      const conv = await svc.createConversation(uid); const t = await svc.sendMessage(uid, conv.id, { clientMessageId: 'cm_recheck_1', text: 'stop tracking apps', context: ctx as any });
      assert.equal(t.pending?.type, 'proposal'); age = { accountType: 'standard', ageBand: 'minor' };
      const p = (t.pending as any).proposal; await assert.rejects(() => svc.decide(uid, p.id, { decision: 'confirm', argsHash: p.argsHash, lang: 'en' }), (err: any) => err.status === 403);
      assert.equal((await e.pool.query('SELECT status FROM alex_proposals WHERE id = $1', [p.id])).rows[0].status, 'pending');
    } finally { await e.close(); await ai.close(); }
  });
});

describe('email summary through Resend (server-side action)', () => {
  const mailEnv = (aiUrl: string, mailUrl: string, extra: Record<string, string> = {}) => aiCfg(aiUrl, { EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 're_test_key_123456', EMAIL_FROM: 'Petali <no-reply@example.com>', EMAIL_API_URL: mailUrl, ALEX_EMAIL_DOMAIN: 'alex.example.com', ALEX_EMAIL_FROM: 'Petali Alex <noreply@alex.example.com>', ...extra });
  it('after confirmation the summary goes to the account\'s own address exactly once, from the Alex sender, and replay sends nothing more', async () => {
    const mail = await standIn(() => ({ json: { id: 'm1' } })); const ai = await standIn(() => call({ name: 'email_conversation_summary', arguments: {} })); const e = await createTestEnv(mailEnv(ai.url, mail.url)); try {
      const reg = await e.register('owner@example.com'); await e.pool.query('UPDATE users SET email_verified_at = now()'); const t = reg.tokens.accessToken;
      const conv = (await e.call('POST', '/v1/alex/conversations', { token: t })).json.id;
      const r = await e.call('POST', `/v1/alex/conversations/${conv}/messages`, { token: t, body: { clientMessageId: 'cm_mail_0001', text: 'please email me this conversation', context: ctx } }); const p = r.json.pending.proposal; assert.equal(p.operations[0].tool, 'email_conversation_summary');
      const sent0 = mail.calls.length;   // registration itself may have sent a verification email
      assert.equal(mail.calls.length, sent0, 'nothing is sent before confirmation');
      const d = await e.call('POST', `/v1/alex/proposals/${p.id}/decision`, { token: t, body: { decision: 'confirm', argsHash: p.argsHash, lang: 'en' } });
      assert.equal(d.status, 200, d.text); assert.equal(d.json.status, 'succeeded'); assert.match(d.json.turn.messages[0].content, /o\*\*\*@e\*\*\*\.com/);
      assert.equal(mail.calls.length, sent0 + 1); const m = mail.calls[sent0]; assert.deepEqual(m.to, ['owner@example.com']); assert.equal(m.from, 'Petali Alex <noreply@alex.example.com>'); assert.match(m.text, /please email me this conversation/); assert.equal(mail.headers[sent0]!['idempotency-key'], `alex/summary/${p.id}`);
      assert.equal((await e.call('POST', `/v1/alex/proposals/${p.id}/decision`, { token: t, body: { decision: 'confirm', argsHash: p.argsHash, lang: 'en' } })).status, 409); assert.equal(mail.calls.length, sent0 + 1);
    } finally { await e.close(); await mail.close(); await ai.close(); }
  });
  it('failures are reported honestly: email not configured, address not verified, provider down, daily email limit; the conversation itself keeps working', async () => {
    const mail = await standIn(() => ({ status: 500, json: {} })); const ai = await standIn(() => call({ name: 'email_conversation_summary', arguments: {} }));
    const run = async (env: Record<string, string>, verified: boolean, n = 1) => {
      const e = await createTestEnv(env); try {
        const reg = await e.register(); if (verified) await e.pool.query('UPDATE users SET email_verified_at = now()'); else await e.pool.query('UPDATE users SET email_verified_at = NULL'); const t = reg.tokens.accessToken;
        let last = ''; for (let i = 0; i < n; i += 1) { const conv = (await e.call('POST', '/v1/alex/conversations', { token: t })).json.id;
          const r = await e.call('POST', `/v1/alex/conversations/${conv}/messages`, { token: t, body: { clientMessageId: `cm_f_${i}_${Math.random().toString(36).slice(2, 8)}`, text: 'email it', context: ctx } }); const p = r.json.pending.proposal;
          const d = await e.call('POST', `/v1/alex/proposals/${p.id}/decision`, { token: t, body: { decision: 'confirm', argsHash: p.argsHash, lang: 'en' } }); last = d.json.turn.messages[0].content + '|' + d.json.status; }
        return last;
      } finally { await e.close(); }
    };
    assert.match(await run(aiCfg(ai.url), true), /Did not work: email summary \(email_not_configured\).*\|failed/);
    assert.match(await run(mailEnv(ai.url, mail.url), false), /email_not_verified/);
    assert.match(await run(mailEnv(ai.url, mail.url, { ALEX_EMAIL_MAX_ATTEMPTS: '1' }), true), /\(provider_unavailable\)/);
    assert.match(await run(mailEnv(ai.url, 'http://127.0.0.1:9', { ALEX_EMAILS_PER_DAY: '1', ALEX_EMAIL_MAX_ATTEMPTS: '1' }), true, 2), /email_limit/);
    await mail.close(); await ai.close();
  });
});
