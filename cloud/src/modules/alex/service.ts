import { createHash } from 'node:crypto';
import { alexSummaryEmail } from '../../lib/email-templates';
import type { Pool } from 'pg';
import { withTransaction } from '../../db/pool';
import type { Config } from '../../config/env';
import { AppError, conflict, forbidden, notFound } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { alexIdempotencyKey, type AlexMailer } from '../../lib/alex-mail';
import type { ConsentService } from '../consent/service';
import { AiError, type AiMessage, type AiProvider } from './cloudflare-ai';
import { costMilli, reserveMilli, toNeurons } from './neurons';
import { getTool, isChangeTool, toolDefinitions, validateCall, type Tool } from './catalog';
import { coreRespond, coreSummarize, type CoreRead, type Suggestion } from './core';
import { smallTalk } from './smalltalk';
import type { Lang } from './knowledge';
import { systemPrompt, type AlexContext } from './prompt';
import { canonicalJson } from './schema';
import { cancelledMessage, expiredMessage, modeNotice, resultMessage, type OpResult, type Operation } from './texts';

// Alex: conversations, the agent loop, daily limits, proposals and their confirmation. The model only ever PROPOSES: a change becomes real only through
// decide(confirm) (an endpoint the model cannot reach: it needs the signed-in person's token) and is executed by trusted code on the person's own computer
// (or, for the email summary, here). Everything the person sees as "done" is built from results that were reported back and verified, never from model text.
export type Mode = 'ai' | 'core';
export type PublicMessage = { id: string; seq: number; role: 'user' | 'assistant'; content: string; createdAt: string; mode?: Mode; notice?: { to: Mode; reason: string }; suggestions?: Suggestion[]; proposalId?: string };
export type PendingRead = { type: 'tool_requests'; calls: { callId: string; name: string; args: Record<string, unknown>; confirm: Tool['confirm'] }[] };
export type PendingProposal = { type: 'proposal'; proposal: { id: string; expiresAt: string; argsHash: string; operations: (Operation & { confirm: Tool['confirm'] })[] } };
export type TurnResult = { conversationId: string; messages: PublicMessage[]; mode: Mode; modeReason: string | null; pending: PendingRead | PendingProposal | null; usage: UsageStatus };
// The daily allowance in Workers AI Neurons. `estimated` is always true: the figure is calculated from the provider-reported token usage of each request and
// the published rate of the model (Cloudflare does not report Neurons per request or per user), see modules/alex/neurons.ts.
export type UsageStatus = { unit: 'neurons'; dailyLimit: number; used: number; remaining: number; percentUsed: number; resetsAt: string; resetTimezone: 'UTC'; estimated: true };

type MsgRow = { id: string; seq: number; role: 'user' | 'assistant' | 'tool'; content: string; client_message_id: string | null; tool_calls: ToolCallRec[] | null; tool_call_id: string | null; tool_name: string | null; meta: Record<string, unknown>; created_at: Date };
type ToolCallRec = { id: string; name: string; args: Record<string, unknown> };
type ProposalRow = { id: string; conversation_id: string; user_id: string; status: string; operations: Operation[]; args_hash: string; expires_at: Date; created_at: Date };

const MAX_HISTORY = 14; const MAX_HISTORY_CHARS = 1800; const MAX_TOOL_RESULT_CHARS = 6000; const MAX_OPERATIONS = 5; const LEASE_SECONDS = 90;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const nextMidnight = (ms: number) => { const d = new Date(ms); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString(); };
const hashOps = (ops: Operation[]) => createHash('sha256').update(canonicalJson(ops)).digest('hex');
const trunc = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}...` : s);
const maskEmail = (e: string) => { const [l = '', d = ''] = e.split('@'); const [h = '', ...t] = d.split('.'); return `${l.slice(0, 1)}***@${h.slice(0, 1)}***.${t.join('.') || 'com'}`; };

export function createAlexService(deps: { pool: Pool; config: Config; ai: AiProvider; alexMail: AlexMailer; consent: ConsentService; log: Logger; now?: () => number }) {
  const { pool, config, ai, alexMail, consent, log } = deps; const cfg = config.assistant;
  const now = deps.now ?? Date.now;
  let quotaDay: string | null = null;                       // set when the provider says its daily allocation is gone: Core until 00:00 UTC (resets on the next day)

  // ---------- account restrictions ----------
  async function accountInfo(userId: string) {
    const c = await consent.statusFor(userId);
    return { child: c.accountType === 'child', minor: c.ageBand === 'child' || c.ageBand === 'minor' };
  }

  // ---------- usage and mode ----------
  async function usageRow(scope: string) {
    const r = await pool.query<{ ai_turns: number; ai_calls: number; emails: number; neurons_milli: string; ai_unmetered: number }>('SELECT ai_turns, ai_calls, emails, neurons_milli, ai_unmetered FROM alex_usage WHERE scope = $1 AND day = $2', [scope, dayOf(now())]);
    const row = r.rows[0];
    return row ? { ...row, neurons_milli: Number(row.neurons_milli) } : { ai_turns: 0, ai_calls: 0, emails: 0, neurons_milli: 0, ai_unmetered: 0 };
  }
  async function bump(scope: string, col: 'ai_turns' | 'ai_calls' | 'core_turns' | 'emails' | 'ai_unmetered', limit: number | null): Promise<boolean> {
    const day = dayOf(now());
    await pool.query('INSERT INTO alex_usage (scope, day) VALUES ($1, $2) ON CONFLICT DO NOTHING', [scope, day]);
    const r = await pool.query(`UPDATE alex_usage SET ${col} = ${col} + 1 WHERE scope = $1 AND day = $2 ${limit === null ? '' : `AND ${col} < $3`} RETURNING ${col}`, limit === null ? [scope, day] : [scope, day, limit]);
    return (r.rowCount ?? 0) > 0;
  }
  async function usageStatus(userId: string): Promise<UsageStatus> {
    const u = await usageRow(`u:${userId}`); const limit = cfg.dailyNeuronsLimit; const used = toNeurons(u.neurons_milli);
    return { unit: 'neurons', dailyLimit: limit, used, remaining: Math.max(0, Math.round((limit - used) * 1000) / 1000), percentUsed: limit > 0 ? Math.min(100, Math.round((used / limit) * 1000) / 10) : 100, resetsAt: nextMidnight(now()), resetTimezone: 'UTC', estimated: true };
  }

  // ---- Neurons: reserve BEFORE the provider call, settle AFTER it ----------------------------------------------------------------------------------------
  // One atomic transaction raises the account's counter AND the global counter by the worst case of the call, only if both stay within their limits. Parallel calls
  // therefore see each other's reservations: N simultaneous requests can never get past the limit. After the call the reservation is replaced by the real cost
  // (calculated from the reported tokens), or refunded when the call consumed nothing. The day is fixed at reservation time so a call that ends after midnight UTC
  // settles on the day it was reserved on.
  async function reserveNeurons(userId: string, amountMilli: number): Promise<{ ok: true; day: string } | { ok: false; reason: 'daily_limit' | 'capacity' }> {
    const day = dayOf(now()); const limitMilli = cfg.dailyNeuronsLimit * 1000; const globalMilli = cfg.globalDailyNeurons * 1000;
    class Over extends Error { constructor(public readonly why: 'daily_limit' | 'capacity') { super(why); } }
    try {
      await withTransaction(pool, async (tx) => {
        for (const sc of [`u:${userId}`, 'global']) await tx.query('INSERT INTO alex_usage (scope, day) VALUES ($1, $2) ON CONFLICT DO NOTHING', [sc, day]);
        const u = await tx.query(`UPDATE alex_usage SET neurons_milli = neurons_milli + $3 WHERE scope = $1 AND day = $2 AND neurons_milli + $3 <= $4 RETURNING 1`, [`u:${userId}`, day, amountMilli, limitMilli]);
        if (!u.rowCount) throw new Over('daily_limit');
        const g = await tx.query(`UPDATE alex_usage SET neurons_milli = neurons_milli + $3 WHERE scope = $1 AND day = $2 AND neurons_milli + $3 <= $4 RETURNING 1`, ['global', day, amountMilli, globalMilli]);
        if (!g.rowCount) throw new Over('capacity');                  // rolls the account's reservation back too
      });
      return { ok: true, day };
    } catch (err) { if (err instanceof Over) return { ok: false, reason: err.why }; throw err; }
  }
  // actualMilli: what the call really cost (0 = nothing consumed, the reservation is returned in full).
  async function settleNeurons(userId: string, day: string, reservedMilli: number, actualMilli: number, unmetered: boolean): Promise<void> {
    const delta = actualMilli - reservedMilli;
    for (const sc of [`u:${userId}`, 'global']) {
      await pool.query(`UPDATE alex_usage SET neurons_milli = GREATEST(0, neurons_milli + $3)${unmetered ? ', ai_unmetered = ai_unmetered + 1' : ''} WHERE scope = $1 AND day = $2`, [sc, day, delta]);
    }
  }
  // The smallest request Alex can make is bigger than its tool catalogue (about 6,900 characters). When less than the worst case of such a request is left, the
  // reservation below would fail anyway, so the status says Core instead of promising AI that cannot be delivered.
  const MIN_REQUEST_CHARS = 6000;
  async function chooseMode(userId: string): Promise<{ mode: Mode; reason: string | null }> {
    if ((await accountInfo(userId)).child) return { mode: 'core', reason: 'child_account' };
    if (!ai.configured) return { mode: 'core', reason: 'not_configured' };
    if (quotaDay === dayOf(now())) return { mode: 'core', reason: 'provider_quota' };
    if (cfg.dailyNeuronsLimit === 0 || !cfg.neuronRates || (await usageRow(`u:${userId}`)).neurons_milli + reserveMilli(MIN_REQUEST_CHARS, cfg.ai.maxOutputTokens, cfg.neuronRates) > cfg.dailyNeuronsLimit * 1000) return { mode: 'core', reason: 'daily_limit' };
    if ((await usageRow('global')).ai_calls >= cfg.globalDailyAiCalls) return { mode: 'core', reason: 'capacity' };
    return { mode: 'ai', reason: null };
  }
  async function status(userId: string) {
    const m = await chooseMode(userId);
    return { mode: m.mode, reason: m.reason, aiConfigured: ai.configured, usage: await usageStatus(userId), limits: { maxMessageChars: cfg.maxMessageChars }, tools: { catalogVersion: 1 } };
  }

  // ---------- conversations ----------
  const pub = (r: MsgRow): PublicMessage | null => {
    if (r.role === 'tool' || (r.role === 'assistant' && r.content === '' && !r.meta['proposalId'])) return null;
    const m: PublicMessage = { id: r.id, seq: r.seq, role: r.role, content: r.content, createdAt: r.created_at.toISOString() };
    if (r.role === 'assistant') {
      if (r.meta['mode'] === 'ai' || r.meta['mode'] === 'core') m.mode = r.meta['mode'];
      if (r.meta['notice']) m.notice = r.meta['notice'] as { to: Mode; reason: string };
      if (Array.isArray(r.meta['suggestions'])) m.suggestions = r.meta['suggestions'] as Suggestion[];
      if (typeof r.meta['proposalId'] === 'string') m.proposalId = r.meta['proposalId'];
    }
    return m;
  };
  async function owned(userId: string, id: string) {
    const r = await pool.query<{ id: string; title: string }>('SELECT id, title FROM alex_conversations WHERE id = $1 AND user_id = $2', [id, userId]);
    if (!r.rows[0]) throw notFound('conversation_not_found', 'No such conversation.');
    return r.rows[0];
  }
  async function createConversation(userId: string) {
    const c = await pool.query<{ id: string; created_at: Date }>('INSERT INTO alex_conversations (user_id) VALUES ($1) RETURNING id, created_at', [userId]);
    return { id: (c.rows[0] as { id: string }).id, title: '', createdAt: (c.rows[0] as { created_at: Date }).created_at.toISOString() };
  }
  async function listConversations(userId: string, limit = 30) {
    const r = await pool.query<{ id: string; title: string; message_count: number; created_at: Date; updated_at: Date }>('SELECT id, title, message_count, created_at, updated_at FROM alex_conversations WHERE user_id = $1 AND message_count > 0 ORDER BY updated_at DESC LIMIT $2', [userId, Math.min(100, Math.max(1, limit))]);
    return { conversations: r.rows.map((x) => ({ id: x.id, title: x.title, messageCount: x.message_count, createdAt: x.created_at.toISOString(), updatedAt: x.updated_at.toISOString() })) };
  }
  async function loadMessages(convId: string): Promise<MsgRow[]> {
    return (await pool.query<MsgRow>('SELECT id, seq, role, content, client_message_id, tool_calls, tool_call_id, tool_name, meta, created_at FROM alex_messages WHERE conversation_id = $1 ORDER BY seq', [convId])).rows;
  }
  async function pendingOf(convId: string, rows?: MsgRow[]): Promise<PendingRead | PendingProposal | null> {
    const all = rows ?? await loadMessages(convId); const last = all[all.length - 1];
    if (last && last.role === 'assistant' && last.tool_calls && last.tool_calls.length) {
      return { type: 'tool_requests', calls: last.tool_calls.map((c) => ({ callId: c.id, name: c.name, args: c.args, confirm: getTool(c.name)?.confirm ?? 'always' })) };
    }
    const pid = last?.role === 'assistant' ? last.meta['proposalId'] : undefined;
    if (typeof pid === 'string') {
      const p = (await pool.query<ProposalRow>('SELECT * FROM alex_proposals WHERE id = $1', [pid])).rows[0];
      if (p && p.status === 'pending' && p.expires_at.getTime() > now()) return proposalView(p);
    }
    return null;
  }
  function proposalView(p: ProposalRow): PendingProposal {
    return { type: 'proposal', proposal: { id: p.id, expiresAt: p.expires_at.toISOString(), argsHash: p.args_hash, operations: p.operations.map((o) => ({ ...o, confirm: getTool(o.tool)?.confirm ?? 'always' })) } };
  }
  async function getConversation(userId: string, id: string) {
    const c = await owned(userId, id); const rows = await loadMessages(id);
    return { id: c.id, title: c.title, messages: rows.map(pub).filter((m): m is PublicMessage => m !== null), pending: await pendingOf(id, rows) };
  }
  async function deleteConversation(userId: string, id: string) {
    const r = await pool.query('DELETE FROM alex_conversations WHERE id = $1 AND user_id = $2', [id, userId]);
    if (!r.rowCount) throw notFound('conversation_not_found', 'No such conversation.');
    return { deleted: true };
  }

  // ---------- lease: one running request per conversation ----------
  async function lease(userId: string, id: string) {
    const r = await pool.query('UPDATE alex_conversations SET busy_until = now() + make_interval(secs => $3) WHERE id = $1 AND user_id = $2 AND (busy_until IS NULL OR busy_until < now()) RETURNING id', [id, userId, LEASE_SECONDS]);
    if (!r.rowCount) { await owned(userId, id); throw conflict('alex_busy', 'Alex is still working on the previous message of this conversation.'); }
  }
  const release = (id: string) => pool.query('UPDATE alex_conversations SET busy_until = NULL WHERE id = $1', [id]).catch(() => undefined);

  async function append(convId: string, m: { role: 'user' | 'assistant' | 'tool'; content?: string; clientMessageId?: string; toolCalls?: ToolCallRec[]; toolCallId?: string; toolName?: string; meta?: Record<string, unknown> }): Promise<MsgRow> {
    const seq = (await pool.query<{ message_count: number }>('UPDATE alex_conversations SET message_count = message_count + 1, updated_at = now() WHERE id = $1 RETURNING message_count', [convId])).rows[0]?.message_count as number;
    const r = await pool.query<MsgRow>('INSERT INTO alex_messages (conversation_id, seq, role, content, client_message_id, tool_calls, tool_call_id, tool_name, meta) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, seq, role, content, client_message_id, tool_calls, tool_call_id, tool_name, meta, created_at',
      [convId, seq, m.role, m.content ?? '', m.clientMessageId ?? null, m.toolCalls ? JSON.stringify(m.toolCalls) : null, m.toolCallId ?? null, m.toolName ?? null, JSON.stringify(m.meta ?? {})]);
    return r.rows[0] as MsgRow;
  }

  // ---------- model conversation ----------
  function history(rows: MsgRow[]): AiMessage[] {
    let start = Math.max(0, rows.length - MAX_HISTORY);
    while (start < rows.length && rows[start]?.role !== 'user') start += 1;                       // never start inside a tool exchange
    const out: AiMessage[] = [];
    for (const r of rows.slice(start)) {
      if (r.role === 'user') out.push({ role: 'user', content: trunc(r.content, MAX_HISTORY_CHARS) });
      else if (r.role === 'assistant') {
        if (r.tool_calls?.length) out.push({ role: 'assistant', content: trunc(r.content, MAX_HISTORY_CHARS), tool_calls: r.tool_calls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: JSON.stringify(c.args) } })) });
        else if (r.content) out.push({ role: 'assistant', content: trunc(r.content, MAX_HISTORY_CHARS) });
      } else out.push({ role: 'tool', tool_call_id: r.tool_call_id ?? 'call', name: r.tool_name ?? 'tool', content: trunc(r.content, MAX_TOOL_RESULT_CHARS) });
    }
    return out;
  }
  const roundsSinceUser = (rows: MsgRow[]) => { let n = 0; for (let i = rows.length - 1; i >= 0 && rows[i]?.role !== 'user'; i -= 1) if (rows[i]?.role === 'tool') n += 1; return n; };

  async function lastMode(rows: MsgRow[]): Promise<Mode | null> {
    for (let i = rows.length - 1; i >= 0; i -= 1) { const m = rows[i]?.meta['mode']; if (m === 'ai' || m === 'core') return m; }
    return null;
  }

  type Ctx = { userId: string; convId: string; ctx: AlexContext; newMessages: PublicMessage[]; mode: Mode; reason: string | null };
  async function say(c: Ctx, content: string, meta: Record<string, unknown> = {}) {
    const row = await append(c.convId, { role: 'assistant', content, meta: { mode: c.mode, ...meta } }); const p = pub(row); if (p) c.newMessages.push(p); return row;
  }
  async function finish(c: Ctx, pending: PendingRead | PendingProposal | null): Promise<TurnResult> {
    return { conversationId: c.convId, messages: c.newMessages, mode: c.mode, modeReason: c.reason, pending, usage: await usageStatus(c.userId) };
  }

  async function coreTurn(c: Ctx, userText: string, prevMode: Mode | null): Promise<TurnResult> {
    const reply = coreRespond(userText, c.ctx.lang);
    const meta: Record<string, unknown> = {};
    if (prevMode === 'ai') meta['notice'] = { to: 'core', reason: c.reason ?? 'provider_error' };      // the mode changed during this conversation: tell the person
    if (reply.suggestions.length) meta['suggestions'] = reply.suggestions;
    if (reply.read) {
      const callId = 'core_1';
      const row = await append(c.convId, { role: 'assistant', content: reply.text, toolCalls: [{ id: callId, name: reply.read.tool, args: {} }], meta: { mode: 'core', ...meta, core: reply.read.then } });
      const p = pub(row); if (p) c.newMessages.push(p);
      return finish(c, await pendingOf(c.convId));
    }
    await say(c, reply.text, meta);
    void bump(`u:${c.userId}`, 'core_turns', null).catch(() => undefined);
    return finish(c, null);
  }

  // The AI part of a turn. Stops when the model answers, needs the desktop to read something, or proposes changes.
  async function aiTurn(c: Ctx, userText: string, rows: MsgRow[], isContinuation: boolean): Promise<TurnResult> {
    let msgs = rows;
    let corrected = false;
    for (let guard = 0; guard < 3; guard += 1) {
      if (!(await bump('global', 'ai_calls', cfg.globalDailyAiCalls))) { c.mode = 'core'; c.reason = 'capacity'; return coreTurnFromAi(c, userText); }
      let result;
      const request = { messages: [{ role: 'system', content: systemPrompt(c.ctx, userText) }, ...history(msgs)] as AiMessage[], tools: toolDefinitions() };
      const rates = cfg.neuronRates;
      if (!rates) { c.mode = 'core'; c.reason = 'not_configured'; return coreTurnFromAi(c, userText); }
      const reserved = reserveMilli(JSON.stringify(request).length, cfg.ai.maxOutputTokens, rates);
      const slot = await reserveNeurons(c.userId, reserved);
      if (!slot.ok) { c.mode = 'core'; c.reason = slot.reason; return coreTurnFromAi(c, userText); }
      try {
        result = await ai.chat(request);
        const pt = result.usage.promptTokens; const ct = result.usage.completionTokens;
        // Real usage reported: charge exactly that (it can be 0). No usage numbers: the worst case stays charged and the call is counted as unmetered.
        if (pt !== null && ct !== null) await settleNeurons(c.userId, slot.day, reserved, Math.max(costMilli(pt, ct, rates), 0), false);
        else await settleNeurons(c.userId, slot.day, reserved, reserved, true);
      } catch (err) {
        const code = err instanceof AiError ? err.code : 'unavailable';
        // A call that provably did not reach the model costs nothing: refund. Timeouts and unreadable answers MAY have been processed: keep the reservation charged.
        const maybeProcessed = code === 'timeout' || code === 'invalid_response';
        await settleNeurons(c.userId, slot.day, reserved, maybeProcessed ? reserved : 0, maybeProcessed).catch((e: unknown) => log.error({ err: (e as Error).message }, 'alex: could not settle Neurons'));
        if (code === 'quota_exhausted') quotaDay = dayOf(now());
        log.warn({ code }, 'alex: AI call failed, falling back to Core');
        c.mode = 'core'; c.reason = code === 'quota_exhausted' ? 'provider_quota' : 'provider_error';
        return coreTurnFromAi(c, userText);
      }
      // keep only well-formed calls the catalog knows
      const valid: { id: string; tool: Tool; args: Record<string, unknown> }[] = []; const problems: string[] = [];
      for (const call of result.toolCalls) { const v = validateCall(call.name, call.arguments); if (v.ok) valid.push({ id: call.id, tool: v.tool, args: v.args }); else problems.push(`${call.name}: ${v.error}`); }
      const reads = valid.filter((v) => !isChangeTool(v.tool)).slice(0, 4);
      const changes = valid.filter((v) => isChangeTool(v.tool));
      if (reads.length) {
        const row = await append(c.convId, { role: 'assistant', content: trunc(result.text, 2000), toolCalls: reads.map((v) => ({ id: v.id, name: v.tool.name, args: v.args })), meta: { mode: 'ai' } });
        const p = pub(row); if (p) c.newMessages.push(p);
        return finish(c, await pendingOf(c.convId));
      }
      if (changes.length) return proposeChanges(c, result.text, changes);
      if (problems.length && !corrected && !result.text) {
        corrected = true;                                                      // one bounded self-correction: tell the model what was wrong
        const row = await append(c.convId, { role: 'assistant', content: '', toolCalls: [{ id: 'bad_1', name: getTool(String(result.toolCalls[0]?.name)) ? String(result.toolCalls[0]?.name) : 'get_app_info', args: {} }], meta: { mode: 'ai', internal: true } });
        await append(c.convId, { role: 'tool', content: JSON.stringify({ ok: false, error: trunc(problems.join('; '), 300) }), toolCallId: 'bad_1', toolName: row.tool_calls?.[0]?.name ?? 'get_app_info', meta: {} });
        msgs = await loadMessages(c.convId); continue;
      }
      const text = result.text || (c.ctx.lang === 'cs' ? 'Tohle se mi nepodařilo správně připravit. Zkus to prosím popsat jinak.' : 'I could not prepare that correctly. Please try describing it differently.');
      const prev = await lastModeBefore(msgs);
      await say(c, text, prev === 'core' && !isContinuation ? { notice: { to: 'ai', reason: 'back' } } : {});
      return finish(c, null);
    }
    return coreTurnFromAi(c, userText);
  }
  async function lastModeBefore(rows: MsgRow[]) { return lastMode(rows); }
  async function coreTurnFromAi(c: Ctx, userText: string): Promise<TurnResult> { return coreTurn(c, userText, 'ai'); }

  async function proposeChanges(c: Ctx, text: string, changes: { id: string; tool: Tool; args: Record<string, unknown> }[]): Promise<TurnResult> {
    const info = await accountInfo(c.userId); const lang = c.ctx.lang;
    const seen = new Set<string>(); const ops: Operation[] = []; const refused: string[] = [];
    for (const ch of changes) {
      if (seen.has(ch.tool.name)) continue; seen.add(ch.tool.name);
      if (ch.tool.protectedForManagedAccounts && (info.child || info.minor)) { refused.push(ch.tool.name); continue; }
      if (ch.tool.executor === 'server' && info.child) { refused.push(ch.tool.name); continue; }
      ops.push({ opId: `op${ops.length + 1}`, tool: ch.tool.name, args: ch.args });
    }
    const serverOp = ops.find((o) => getTool(o.tool)?.executor === 'server');
    const finalOps = (serverOp ? [serverOp] : ops).slice(0, MAX_OPERATIONS);
    if (!finalOps.length) {
      await say(c, lang === 'cs' ? 'Tuto změnu pro tento účet připravit nemohu, protože ji řídí rodič nebo správce. Můžeš ji případně změnit sám v Nastavení, pokud ti to pravidla dovolují.' : 'I cannot prepare that change for this account because it is controlled by a parent or administrator. You may be able to change it yourself in Settings if the rules allow it.');
      return finish(c, null);
    }
    const argsHash = hashOps(finalOps);
    const expires = new Date(now() + cfg.proposalTtlSeconds * 1000);
    const pr = await pool.query<ProposalRow>('INSERT INTO alex_proposals (conversation_id, user_id, operations, args_hash, expires_at) VALUES ($1,$2,$3,$4,$5) RETURNING *', [c.convId, c.userId, JSON.stringify(finalOps), argsHash, expires]);
    const p = pr.rows[0] as ProposalRow;
    const intro = text || (lang === 'cs' ? 'Připravil jsem změnu. Zkontroluj ji prosím v potvrzovacím okně.' : 'I prepared a change. Please review it in the confirmation window.');
    await say(c, trunc(intro, 2000), { proposalId: p.id, ...(refused.length ? { refused } : {}) });
    return finish(c, proposalView(p));
  }

  async function trySmallTalk(c: Ctx, text: string, rows: MsgRow[], prev: Mode | null): Promise<TurnResult | null> {
    const before = rows.slice(0, -1);                                                  // everything before the message that was just stored
    const lastRow = before[before.length - 1];
    if (lastRow && ((lastRow.role === 'assistant' && ((lastRow.tool_calls?.length ?? 0) > 0 || typeof lastRow.meta['proposalId'] === 'string')) || lastRow.role === 'tool')) return null;
    const lastAssistant = [...before].reverse().find((r) => r.role === 'assistant' && r.content !== '');
    const turns = before.filter((r) => r.role === 'assistant' && r.content !== '').length;
    const mode: Mode = prev ?? (await chooseMode(c.userId)).mode;
    const reply = smallTalk(text, c.ctx.lang, { lastAssistantText: lastAssistant?.content ?? null, assistantTurns: turns, mode });
    if (!reply) return null;
    c.mode = mode; c.reason = null;
    await say(c, reply.text, { smalltalk: reply.kinds });
    void bump(`u:${c.userId}`, 'core_turns', null).catch(() => undefined);
    return finish(c, null);
  }

  // ---------- public operations ----------
  async function sendMessage(userId: string, convId: string, input: { clientMessageId: string; text: string; context: AlexContext }): Promise<TurnResult> {
    await owned(userId, convId); await lease(userId, convId);
    try {
      const text = input.text.trim();
      if (text.length === 0 || text.length > cfg.maxMessageChars) throw new AppError(400, 'message_length', `A message must be 1 to ${cfg.maxMessageChars} characters.`);
      const existing = (await pool.query<{ seq: number }>('SELECT seq FROM alex_messages WHERE conversation_id = $1 AND client_message_id = $2', [convId, input.clientMessageId])).rows[0];
      const c: Ctx = { userId, convId, ctx: input.context, newMessages: [], mode: 'core', reason: null };
      if (existing) {                                                                   // a retry of a message that was already stored: never process twice
        const rows = await loadMessages(convId); const after = rows.filter((r) => r.seq >= existing.seq);
        const answered = after.some((r) => r.role === 'assistant');
        if (answered || rows[rows.length - 1]?.role !== 'user') {
          c.newMessages = after.map(pub).filter((m): m is PublicMessage => m !== null);
          const last = [...after].reverse().find((r) => r.meta['mode']); c.mode = (last?.meta['mode'] as Mode) ?? 'core';
          return finish(c, await pendingOf(convId, rows));
        }
      } else {
        const row = await append(convId, { role: 'user', content: text, clientMessageId: input.clientMessageId });
        const p = pub(row); if (p) c.newMessages.push(p);
        const conv = (await pool.query<{ title: string }>('SELECT title FROM alex_conversations WHERE id = $1', [convId])).rows[0];
        if (conv && conv.title === '') await pool.query('UPDATE alex_conversations SET title = $2 WHERE id = $1', [convId, trunc(text.replace(/\s+/g, ' '), 60)]);
      }
      const rows = await loadMessages(convId); const prev = await lastMode(rows.slice(0, -1));
      // Greetings, thanks, "how are you?", "who are you?", "help": answered here, at once, with no AI request and no tool (see smalltalk.ts). Never while something is
      // still waiting from the previous turn (a read the desktop owes, or a proposal), so a short reply can never be taken away from the flow that asked for it.
      const small = await trySmallTalk(c, text, rows, prev);
      if (small) return small;
      const m = await chooseMode(userId); c.mode = m.mode; c.reason = m.reason;
      if (m.mode === 'ai') await bump(`u:${userId}`, 'ai_turns', null);                 // statistics only: the limit is in Neurons, enforced per provider call
      if (c.mode === 'ai') { c.newMessages = c.newMessages.filter((x) => x.role === 'user'); return await aiTurn(c, text, rows, false); }
      return await coreTurn(c, text, prev);
    } finally { await release(convId); }
  }

  async function submitToolResults(userId: string, convId: string, input: { results: { callId: string; ok: boolean; data?: unknown; code?: string }[]; context: AlexContext }): Promise<TurnResult> {
    await owned(userId, convId); await lease(userId, convId);
    try {
      const rows = await loadMessages(convId); const last = rows[rows.length - 1];
      if (!last || last.role !== 'assistant' || !last.tool_calls?.length) throw conflict('no_pending_tool_calls', 'Alex is not waiting for tool results.');
      const expected = new Set(last.tool_calls.map((x) => x.id)); const got = new Set(input.results.map((x) => x.callId));
      if (expected.size !== got.size || [...expected].some((x) => !got.has(x))) throw new AppError(400, 'tool_results_mismatch', 'The results do not match the requested tools.');
      const c: Ctx = { userId, convId, ctx: input.context, newMessages: [], mode: (last.meta['mode'] as Mode) ?? 'core', reason: null };
      for (const r of input.results) {
        const call = last.tool_calls.find((x) => x.id === r.callId) as ToolCallRec;
        const content = JSON.stringify(r.ok ? { ok: true, data: r.data ?? null } : { ok: false, code: r.code ?? 'failed' });
        if (content.length > MAX_TOOL_RESULT_CHARS) throw new AppError(400, 'tool_result_too_large', 'A tool result is too large.');
        await append(convId, { role: 'tool', content, toolCallId: r.callId, toolName: call.name });
      }
      if (c.mode === 'core') {                                                         // Core asked for a read: print only what was measured
        const then = last.meta['core'] as CoreRead['then'] | undefined; const first = input.results[0];
        const text = first && first.ok && then ? coreSummarize(then, first.data, c.ctx.lang) : (c.ctx.lang === 'cs' ? 'Měření se nepodařilo přečíst, proto nemohu nic říct o aktuálním stavu.' : 'I could not read the measurements, so I cannot say anything about the current state.');
        await say(c, text); return finish(c, null);
      }
      const all = await loadMessages(convId);
      if (roundsSinceUser(all) > cfg.maxToolRounds * 4) { await say(c, c.ctx.lang === 'cs' ? 'Došel jsem k limitu kroků pro jednu zprávu. Zeptej se prosím znovu konkrétněji.' : 'I reached the step limit for one message. Please ask again more specifically.'); return finish(c, null); }
      const userText = [...all].reverse().find((r) => r.role === 'user')?.content ?? '';
      return await aiTurn(c, userText, all, true);
    } finally { await release(convId); }
  }

  async function loadProposal(userId: string, id: string): Promise<ProposalRow> {
    const p = (await pool.query<ProposalRow>('SELECT * FROM alex_proposals WHERE id = $1 AND user_id = $2', [id, userId])).rows[0];
    if (!p) throw notFound('proposal_not_found', 'No such proposal.');
    return p;
  }
  async function resultCtx(userId: string, p: ProposalRow, lang: Lang): Promise<Ctx> {
    return { userId, convId: p.conversation_id, ctx: { lang, edition: 'full', appVersion: '0' }, newMessages: [], mode: 'core', reason: null };
  }

  async function decide(userId: string, proposalId: string, input: { decision: 'confirm' | 'cancel'; argsHash: string; lang: Lang }) {
    const p0 = await loadProposal(userId, proposalId); await lease(userId, p0.conversation_id);
    try {
      const lang = input.lang; const c = await resultCtx(userId, p0, lang); c.mode = (await lastMode(await loadMessages(p0.conversation_id))) ?? 'core';
      if (p0.status === 'pending' && p0.expires_at.getTime() <= now()) {
        await pool.query("UPDATE alex_proposals SET status = 'expired', decided_at = now() WHERE id = $1 AND status = 'pending'", [p0.id]);
        await say(c, expiredMessage(lang)); throw new AppError(410, 'proposal_expired', 'This proposal has expired.');
      }
      if (input.decision === 'cancel') {
        const r = await pool.query("UPDATE alex_proposals SET status = 'cancelled', decided_at = now() WHERE id = $1 AND user_id = $2 AND status = 'pending' RETURNING id", [p0.id, userId]);
        if (!r.rowCount) throw conflict('proposal_not_pending', 'This proposal was already decided.');
        await say(c, cancelledMessage(lang)); return { status: 'cancelled' as const, turn: await finish(c, null) };
      }
      if (input.argsHash !== p0.args_hash) throw conflict('proposal_changed', 'The confirmed operations are not the ones that were proposed.');
      // re-check everything at the moment of approval: the catalog, the account's permissions, the arguments
      const info = await accountInfo(userId);
      for (const op of p0.operations) {
        const v = validateCall(op.tool, op.args); const tool = getTool(op.tool);
        if (!v.ok || !tool) throw new AppError(400, 'proposal_invalid', 'The proposal is not valid.');
        if ((tool.protectedForManagedAccounts && (info.child || info.minor)) || (tool.executor === 'server' && info.child)) throw forbidden('action_not_allowed', 'This account may not do that.');
      }
      const ok = await pool.query("UPDATE alex_proposals SET status = 'approved', decided_at = now() WHERE id = $1 AND user_id = $2 AND status = 'pending' AND expires_at > $4 AND args_hash = $3 RETURNING id", [p0.id, userId, input.argsHash, new Date(now())]);
      if (!ok.rowCount) throw conflict('proposal_not_pending', 'This proposal was already decided.');                        // replay: exactly one approval, ever
      const serverOp = p0.operations.find((o) => getTool(o.tool)?.executor === 'server');
      if (serverOp) {
        const res = await runServerOp(userId, p0, serverOp, lang);
        const msg = resultMessage(p0.operations, [{ opId: serverOp.opId, ok: res.ok, verified: res.ok, ...(res.code ? { code: res.code } : {}) }], lang);
        await pool.query('UPDATE alex_proposals SET status = $2, completed_at = now(), result = $3 WHERE id = $1', [p0.id, msg.status, JSON.stringify({ results: [{ opId: serverOp.opId, ok: res.ok, code: res.code ?? null }] })]);
        await say(c, res.ok ? res.text : msg.text);
        return { status: msg.status, turn: await finish(c, null) };
      }
      return { status: 'approved' as const, operations: p0.operations, turn: null };
    } finally { await release(p0.conversation_id); }
  }

  async function runServerOp(userId: string, p: ProposalRow, op: Operation, lang: Lang): Promise<{ ok: boolean; text: string; code?: string }> {
    if (op.tool !== 'email_conversation_summary') return { ok: false, text: '', code: 'unsupported' };
    if (!alexMail.configured) return { ok: false, text: '', code: 'email_not_configured' };
    const u = (await pool.query<{ email: string; email_verified_at: Date | null }>('SELECT email, email_verified_at FROM users WHERE id = $1', [userId])).rows[0];
    if (!u || !u.email_verified_at) return { ok: false, text: '', code: 'email_not_verified' };
    if (!(await bump(`u:${userId}`, 'emails', cfg.emailsPerDay))) return { ok: false, text: '', code: 'email_limit' };
    const rows = (await loadMessages(p.conversation_id)).map(pub).filter((m): m is PublicMessage => m !== null);
    const body = rows.map((m) => `${m.role === 'user' ? (lang === 'cs' ? 'Ty' : 'You') : 'Alex'}: ${m.content}`).join('\n\n');
    const mail = alexSummaryEmail({ lang, body });
    const r = await alexMail.send({ to: u.email, subject: mail.subject, text: mail.text, html: mail.html, idempotencyKey: alexIdempotencyKey('summary', p.id) });
    if (r.status === 'sent' || r.status === 'duplicate') return { ok: true, text: lang === 'cs' ? `Hotovo: shrnutí jsem poslal na ${maskEmail(u.email)}.` : `Done: I sent the summary to ${maskEmail(u.email)}.` };
    return { ok: false, text: '', code: r.status === 'failed' ? r.code : r.status };
  }

  async function reportResult(userId: string, proposalId: string, input: { results: OpResult[]; lang: Lang }) {
    const p0 = await loadProposal(userId, proposalId); await lease(userId, p0.conversation_id);
    try {
      if (p0.status !== 'approved') throw conflict('proposal_not_approved', 'This proposal is not waiting for a result.');
      if (p0.operations.some((o) => getTool(o.tool)?.executor === 'server')) throw conflict('proposal_not_client_side', 'This proposal is executed by the server.');
      const ids = new Set(p0.operations.map((o) => o.opId));
      if (input.results.some((r) => !ids.has(r.opId)) || new Set(input.results.map((r) => r.opId)).size !== input.results.length) throw new AppError(400, 'result_mismatch', 'The results do not match the proposal.');
      const msg = resultMessage(p0.operations, input.results, input.lang);
      const r = await pool.query("UPDATE alex_proposals SET status = $3, completed_at = now(), result = $4 WHERE id = $1 AND user_id = $2 AND status = 'approved' RETURNING id", [p0.id, userId, msg.status, JSON.stringify({ results: input.results })]);
      if (!r.rowCount) throw conflict('proposal_not_approved', 'This proposal already has a result.');
      const c = await resultCtx(userId, p0, input.lang); c.mode = (await lastMode(await loadMessages(p0.conversation_id))) ?? 'core';
      await say(c, msg.text); return { status: msg.status, turn: await finish(c, null) };
    } finally { await release(p0.conversation_id); }
  }

  return { status, createConversation, listConversations, getConversation, deleteConversation, sendMessage, submitToolResults, decide, reportResult, chooseMode, usageStatus };
}
export type AlexService = ReturnType<typeof createAlexService>;
