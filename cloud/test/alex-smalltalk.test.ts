import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { smallTalk, type SmallTalkContext } from '../src/modules/alex/smalltalk';
import { coreRespond } from '../src/modules/alex/core';
import { systemPrompt } from '../src/modules/alex/prompt';
import { createTestEnv, type TestEnv } from './helpers';

// Alex's conversational behaviour (1.7.0 final improvements): greetings and small talk are answered at once, in the right language, without an AI request,
// without a tool and without spending Neurons; real requests are never swallowed; the "I do not understand" answer is useful.
const fresh: SmallTalkContext = { lastAssistantText: null, assistantTurns: 0, mode: 'ai' };
const ACCOUNT = 'a'.repeat(32); const TOKEN = 'cf-token-abcdefghijklmnopqrstuvwxyz';
const base = { DATABASE_URL: 'postgres://u:p@localhost/db', JWT_ACCESS_SECRET: 'k3Jd8sLq0Zx7VbN2mQw9TgHy5RuPc1AeFo4Ki6Dj', NODE_ENV: 'test' };
const ctx = { lang: 'en', edition: 'full', appVersion: '1.7.0' };

describe('smallTalk(): recognition', () => {
  const greetings = ['Hello', 'hello!', 'Hi', 'hi alex', 'Hey', 'HEY!!!', 'heyyyy', 'Hellooo', 'Good morning', 'good evening!', 'Hi there', 'hello again', '👋', 'Yo'];
  for (const g of greetings) it(`greeting: ${JSON.stringify(g)}`, () => { const r = smallTalk(g, 'en', fresh); assert.ok(r, g); assert.ok(r.kinds.includes('greeting')); assert.ok(r.text.length > 5); assert.match(r.text, /\?$/); });
  const cs = ['Ahoj', 'ahoj!', 'Čau', 'Dobrý den', 'Dobré ráno', 'Dobrý večer', 'Nazdar', 'ahojky', 'Ahooooj'];
  for (const g of cs) it(`czech greeting: ${JSON.stringify(g)}`, () => { const r = smallTalk(g, 'cs', fresh); assert.ok(r, g); assert.equal(r.lang, 'cs'); assert.ok(r.kinds.includes('greeting')); });
  it('good morning is answered with good morning, in both languages', () => {
    assert.match(smallTalk('Good morning', 'en', fresh)!.text, /^Good morning!/); assert.match(smallTalk('Dobré ráno', 'cs', fresh)!.text, /^Dobré ráno!/);
  });
  it('"How are you?" is answered honestly and then asks what the person needs', () => {
    for (const t of ['How are you?', 'how are you doing', "How's it going?", 'hello, how are you?', 'Hi Alex! How are you today?']) { const r = smallTalk(t, 'en', fresh)!; assert.ok(r.kinds.includes('howareyou'), t); assert.match(r.text, /thank/i); assert.match(r.text, /\?$/); }
    const c = smallTalk('Ahoj, jak se máš?', 'cs', fresh)!; assert.equal(c.lang, 'cs'); assert.match(c.text, /Mám se dobře|Všechno v pořádku/);
  });
  it('thanks, goodbye, identity and help', () => {
    assert.ok(smallTalk('thanks!', 'en', fresh)!.kinds.includes('thanks')); assert.match(smallTalk('Děkuji', 'cs', fresh)!.text, /Rádo se stalo|Není zač/);
    assert.ok(smallTalk('bye', 'en', fresh)!.kinds.includes('bye')); assert.match(smallTalk('Na shledanou', 'cs', fresh)!.text, /shledanou|Měj se/);
    assert.match(smallTalk('who are you?', 'en', fresh)!.text, /AI, not a person/); assert.match(smallTalk('are you a bot', 'en', { ...fresh, mode: 'core' })!.text, /automated helper, not a person/);
    assert.match(smallTalk('Kdo jsi?', 'cs', fresh)!.text, /umělá inteligence/);
    assert.match(smallTalk('what can you do?', 'en', fresh)!.text, /dark mode/); assert.match(smallTalk('help', 'en', { ...fresh, mode: 'core' })!.text, /Core mode/); assert.match(smallTalk('Co umíš?', 'cs', fresh)!.text, /Petali/);
  });
  it('answers in the language the person wrote, not the app language; neutral words follow the app language', () => {
    assert.equal(smallTalk('hello', 'cs', fresh)!.lang, 'en'); assert.equal(smallTalk('ahoj', 'en', fresh)!.lang, 'cs'); assert.equal(smallTalk('ok', 'cs', fresh)!.lang, 'cs'); assert.equal(smallTalk('👋', 'en', fresh)!.lang, 'en');
  });
  it('a second greeting in the same conversation does not repeat the first one', () => {
    const first = smallTalk('hello', 'en', fresh)!.text; const again = smallTalk('hello', 'en', { ...fresh, assistantTurns: 2, lastAssistantText: 'Some answer.' })!.text; assert.notEqual(first.split(' ')[0], again.split(' ')[0]); assert.match(again, /again/i);
  });
  it('punctuation only is a polite request to rephrase, never silence', () => { for (const t of ['?', '???', '...', '!']) { const r = smallTalk(t, 'en', fresh)!; assert.deepEqual(r.kinds, ['unclear']); assert.match(r.text, /did not catch/); } });
});

describe('smallTalk(): a real request is never swallowed', () => {
  const real = [
    'hello, my CPU is hot', 'hi can you turn on dark mode', 'Hello what is my cpu temperature', 'thanks, now turn off notifications', 'how are you and why is my fan loud',
    'help me with sync', 'good morning, change the language to english', 'ahoj, jak zapnu tmavý režim?', 'Děkuji, a teď vypni oznámení', 'what is Petali', 'how do I turn on dark mode', 'ok turn it on',
    'hello'.repeat(30), 'x'.repeat(200), '',
  ];
  for (const t of real) it(`goes on to the normal flow: ${JSON.stringify(t.slice(0, 40))}`, () => assert.equal(smallTalk(t, 'en', fresh), null));
  it('"ok" / "yes"-style words are small talk only when Alex did not just ask something', () => {
    assert.ok(smallTalk('ok', 'en', { ...fresh, assistantTurns: 1, lastAssistantText: 'Dark mode is in Settings.' }));
    assert.equal(smallTalk('ok', 'en', { ...fresh, assistantTurns: 1, lastAssistantText: 'Shall I switch it on for you?' }), null);
    assert.equal(smallTalk('super', 'cs', { ...fresh, assistantTurns: 1, lastAssistantText: 'Chceš to zapnout?' }), null);
    assert.equal(smallTalk('yes', 'en', fresh), null); assert.equal(smallTalk('ano', 'cs', fresh), null); assert.equal(smallTalk('no', 'en', fresh), null);
  });
  it('thanks stays small talk even after a question (it cannot be an answer)', () => assert.ok(smallTalk('thanks', 'en', { ...fresh, assistantTurns: 1, lastAssistantText: 'Anything else?' })));
});

describe('Alex does not understand: a useful answer and a better prompt', () => {
  it('Core says what it understood-not, which topics it knows and gives examples to try', () => {
    const en = coreRespond('zxqv blorp', 'en'); assert.match(en.text, /did not understand/); assert.match(en.text, /Core mode/); assert.match(en.text, /dark mode/); assert.equal(en.suggestions[0]!.args.section, 'settings');
    const cs = coreRespond('zxqv blorp', 'cs'); assert.match(cs.text, /nerozuměl/); assert.match(cs.text, /režimu Core/); assert.match(cs.text, /noční režim/);
  });
  it('the AI prompt tells the model to answer small talk without tools and to ask when unsure', () => {
    const p = systemPrompt({ lang: 'en', edition: 'full', appVersion: '1.7.0' }, 'hi');
    assert.match(p, /do NOT call any tool/); assert.match(p, /ONE short clarifying question/); assert.match(p, /do not repeat a greeting/);
  });
});

type Stand = { url: string; calls: any[]; close(): Promise<void> };
function standIn(): Promise<Stand> {
  const calls: any[] = [];
  const server: Server = createServer((req, res) => { let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', () => { calls.push(JSON.parse(raw || '{}')); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: true, result: { response: 'AI answer', usage: { prompt_tokens: 3000, completion_tokens: 40 } } })); }); });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as any).port}`, calls, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) })));
}

describe('small talk through the API: no AI request, no Neurons, no tool, measured', () => {
  let ai: Stand; let env: TestEnv; let token = ''; let n = 0;
  const post = (conv: string, text: string, lang = 'en') => env.call('POST', `/v1/alex/conversations/${conv}/messages`, { token, body: { clientMessageId: `cm_st_${++n}_abcdefgh`, text, context: { ...ctx, lang } } });
  const conv = async () => (await env.call('POST', '/v1/alex/conversations', { token })).json.id as string;
  const neurons = async () => Number((await env.pool.query("SELECT COALESCE(SUM(neurons_milli),0) AS s FROM alex_usage")).rows[0].s);
  // Counts every statement the service sends to PostgreSQL (direct and inside transactions).
  function countQueries(): { stop(): number } {
    let count = 0; const pool: any = env.pool; const q = pool.query.bind(pool); const c = pool.connect.bind(pool);
    pool.query = (...a: any[]) => { count += 1; return q(...a); };
    pool.connect = async (...a: any[]) => { const client = await c(...a); if (client && !client.__counted) { const cq = client.query.bind(client); client.query = (...x: any[]) => { count += 1; return cq(...x); }; client.__counted = true; } return client; };
    return { stop() { pool.query = q; pool.connect = c; return count; } };
  }
  before(async () => {
    ai = await standIn();
    env = await createTestEnv({ ...base, ALEX_DAILY_NEURONS_LIMIT: '1000000', ALEX_GLOBAL_DAILY_NEURONS: '10000000', RATE_LIMIT_ALEX_MESSAGE_MAX: '100000', RATE_LIMIT_ALEX_MAX: '100000', CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: TOKEN, ALEX_AI_API_URL: ai.url, ALEX_GLOBAL_DAILY_AI_CALLS: '100000' } as any);
    token = (await env.register()).tokens.accessToken as string;
  });
  after(async () => { await env.close(); await ai.close(); });

  it('"Hello" gets a greeting: no provider call, no Neurons, no tool request, no pending state', async () => {
    const c = await conv(); const before = await neurons(); const r = await post(c, 'Hello');
    assert.equal(r.status, 200, r.text); assert.equal(ai.calls.length, 0); assert.equal(await neurons(), before); assert.equal(r.json.pending, null);
    assert.equal(r.json.messages.length, 2); assert.equal(r.json.messages[0].role, 'user'); assert.equal(r.json.messages[1].role, 'assistant'); assert.match(r.json.messages[1].content, /^(Hello|Hi there|Hey)!.*\?$/); assert.equal(r.json.mode, 'ai');
  });
  it('every greeting and basic question of the task is answered without the provider', async () => {
    const c = await conv();
    for (const t of ['Hi', 'Hey', 'Good morning', 'How are you?']) { const r = await post(c, t); assert.equal(r.status, 200, t); assert.equal(r.json.pending, null, t); assert.ok(r.json.messages.at(-1).content.length > 10, t); }
    assert.equal(ai.calls.length, 0);
    const h = (await env.call('GET', `/v1/alex/conversations/${c}`, { token })).json; assert.equal(h.messages.length, 8);
  });
  it('Czech greeting in a Czech app, English greeting in a Czech app', async () => {
    const c = await conv(); assert.match((await post(c, 'Ahoj', 'cs')).json.messages[1].content, /^(Ahoj|Dobrý den|Zdravím)!/); assert.match((await post(c, 'hello', 'cs')).json.messages.at(-1).content, /again|Hello|Hi|Hey/i); assert.equal(ai.calls.length, 0);
  });
  it('a real request in the same conversation still reaches the AI, and it can see the greeting before it (continuity)', async () => {
    const c = await conv(); await post(c, 'Hi'); assert.equal(ai.calls.length, 0);
    const r = await post(c, 'how do I turn on dark mode'); assert.equal(r.status, 200, r.text); assert.equal(ai.calls.length, 1); assert.equal(r.json.messages.at(-1).content, 'AI answer');
    const roles = ai.calls[0].messages.map((m: any) => m.role); assert.deepEqual(roles.slice(1), ['user', 'assistant', 'user']); assert.match(ai.calls[0].messages[2].content, /Hello|Hi|Hey/);
    const callsBefore = ai.calls.length; await post(c, 'thank you'); assert.equal(ai.calls.length, callsBefore);
  });
  it('does not take over while the previous turn is waiting for something (a tool read or a proposal)', async () => {
    const c = await conv(); const id = (await env.pool.query('SELECT user_id FROM alex_conversations WHERE id = $1', [c])).rows[0].user_id;
    await env.pool.query("INSERT INTO alex_messages (conversation_id, seq, role, content, tool_calls, meta) VALUES ($1, 0, 'assistant', 'Reading.', $2, '{\"mode\":\"ai\"}')", [c, JSON.stringify([{ id: 't1', name: 'get_app_info', args: {} }])]);
    void id; const before = ai.calls.length; const r = await post(c, 'hello'); assert.equal(r.status, 200, r.text); assert.equal(r.json.messages.some((m: any) => m.role === 'assistant' && /^(Hello|Hi there|Hey)!/.test(m.content)), false); assert.ok(ai.calls.length >= before);
  });
  it('a retry of the same message id never creates a second answer', async () => {
    const c = await conv(); const body = { clientMessageId: 'cm_retry_smalltalk_1', text: 'hello', context: ctx };
    const a = await env.call('POST', `/v1/alex/conversations/${c}/messages`, { token, body }); const b = await env.call('POST', `/v1/alex/conversations/${c}/messages`, { token, body });
    assert.equal(a.status, 200); assert.equal(b.status, 200); const h = (await env.call('GET', `/v1/alex/conversations/${c}`, { token })).json; assert.equal(h.messages.length, 2);
  });
  it('MEASURED: a greeting costs 0 provider calls and 0 Neurons; a real question costs 1 call; database statements are counted for both', async () => {
    const c1 = await conv(); const q1 = countQueries(); const callsA = ai.calls.length; const nA = await neurons(); await post(c1, 'Hello'); const greetingQueries = q1.stop(); const greetingCalls = ai.calls.length - callsA; const greetingNeurons = (await neurons()) - nA;
    const c2 = await conv(); const q2 = countQueries(); const callsB = ai.calls.length; const nB = await neurons(); await post(c2, 'how do I turn on dark mode'); const questionQueries = q2.stop(); const questionCalls = ai.calls.length - callsB; const questionNeurons = (await neurons()) - nB;
    console.log(`MEASURED greeting: ${greetingCalls} provider calls, ${greetingNeurons} Neuron-milli, ${greetingQueries} SQL statements | question: ${questionCalls} provider call, ${questionNeurons} Neuron-milli, ${questionQueries} SQL statements`);
    assert.equal(greetingCalls, 0); assert.equal(greetingNeurons, 0); assert.equal(questionCalls, 1); assert.ok(questionNeurons > 0); assert.ok(greetingQueries < questionQueries);
  });
});
