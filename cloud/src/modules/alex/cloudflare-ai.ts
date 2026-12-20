import type { Config } from '../../config/env';

// Cloudflare Workers AI adapter (the only file that knows the provider's wire format). Credentials come from the backend environment and never leave this process.
// POST {apiUrl}/accounts/{accountId}/ai/run/{model}  { messages, tools, max_tokens }  ->  { success, result: { response, tool_calls[] }, errors[] }
// (some models answer in the OpenAI shape, result.choices[0].message; both are understood). Bounded: one request timeout, at most ONE retry, only for
// failures that did not produce an answer (network, timeout, 5xx, a per-minute rate limit). A daily-quota error is never retried.
export type AiMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; name: string; content: string };
export type AiToolCall = { id: string; name: string; arguments: unknown };
export type AiResult = { text: string; toolCalls: AiToolCall[]; usage: { promptTokens: number | null; completionTokens: number | null } };
export type AiErrorCode = 'not_configured' | 'auth' | 'quota_exhausted' | 'rate_limited' | 'timeout' | 'unavailable' | 'bad_request' | 'invalid_response';
export class AiError extends Error {
  constructor(public readonly code: AiErrorCode, message: string, public readonly retryable = false) { super(message); this.name = 'AiError'; }
}
export type AiProvider = { readonly configured: boolean; readonly model: string; chat(input: { messages: AiMessage[]; tools?: unknown[]; maxTokens?: number }): Promise<AiResult> };

const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_REQUEST_CHARS = 60_000;

export function createCloudflareAi(cfg: Config['assistant']['ai'], deps: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {}): AiProvider {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (!cfg.accountId || !cfg.apiToken) {
    return { configured: false, model: cfg.model, async chat() { throw new AiError('not_configured', 'Cloudflare AI is not configured.'); } };
  }
  const accountId = cfg.accountId; const token = cfg.apiToken;
  const url = `${cfg.apiUrl}/accounts/${accountId}/ai/run/${cfg.model}`;

  async function once(body: string): Promise<AiResult> {
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), cfg.timeoutMs);
    let res: Response; let text: string;
    try {
      res = await fetchImpl(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'petali-cloud' }, body, signal: ctl.signal, redirect: 'error' });
      text = await res.text();
    } catch (err) {
      const aborted = (err as { name?: string }).name === 'AbortError';
      throw new AiError(aborted ? 'timeout' : 'unavailable', aborted ? 'The AI provider did not answer in time.' : 'The AI provider could not be reached.', true);
    } finally { clearTimeout(timer); }
    if (text.length > MAX_RESPONSE_BYTES) throw new AiError('invalid_response', 'The AI response was too large.');
    let json: { success?: boolean; result?: Record<string, unknown>; errors?: { code?: number; message?: string }[] } | null = null;
    try { json = JSON.parse(text); } catch { json = null; }
    if (!res.ok || json?.success === false) {
      const code = json?.errors?.[0]?.code;
      if (code === 3036) throw new AiError('quota_exhausted', 'The daily AI allocation is used up.');
      if (res.status === 401 || res.status === 403 || code === 10000) throw new AiError('auth', 'The AI provider refused the credentials.');
      if (res.status === 429 || code === 3021) throw new AiError('rate_limited', 'The AI provider is rate limiting requests.', true);
      if (res.status >= 500) throw new AiError('unavailable', 'The AI provider is temporarily unavailable.', true);
      throw new AiError('bad_request', 'The AI provider rejected the request.');
    }
    return parseResult(json?.result);
  }

  return {
    configured: true, model: cfg.model,
    async chat({ messages, tools, maxTokens }) {
      const body = JSON.stringify({ messages, ...(tools && tools.length ? { tools } : {}), max_tokens: Math.min(maxTokens ?? cfg.maxOutputTokens, cfg.maxOutputTokens) });
      if (body.length > MAX_REQUEST_CHARS) throw new AiError('bad_request', 'The request to the AI provider is too large.');
      try { return await once(body); } catch (err) {
        if (!(err instanceof AiError) || !err.retryable) throw err;
        await sleep(err.code === 'rate_limited' ? 1500 : 400);
        return once(body);
      }
    },
  };
}

export function parseResult(result: Record<string, unknown> | undefined): AiResult {
  if (!result || typeof result !== 'object') throw new AiError('invalid_response', 'The AI provider returned no result.');
  const usage = (result['usage'] ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const u = { promptTokens: num(usage['prompt_tokens']), completionTokens: num(usage['completion_tokens']) };
  let text = ''; let raw: unknown[] = [];
  const choice = Array.isArray(result['choices']) ? (result['choices'][0] as { message?: Record<string, unknown> } | undefined)?.message : undefined;
  if (choice) { text = typeof choice['content'] === 'string' ? choice['content'] : ''; raw = Array.isArray(choice['tool_calls']) ? choice['tool_calls'] : []; }
  else { text = typeof result['response'] === 'string' ? result['response'] : ''; raw = Array.isArray(result['tool_calls']) ? result['tool_calls'] : []; }
  const toolCalls: AiToolCall[] = [];
  for (const [i, c] of raw.slice(0, 8).entries()) {
    const o = c as { id?: unknown; name?: unknown; arguments?: unknown; function?: { name?: unknown; arguments?: unknown } };
    const name = typeof o.function?.name === 'string' ? o.function.name : o.name; const args = o.function ? o.function.arguments : o.arguments;
    if (typeof name !== 'string') continue;
    toolCalls.push({ id: typeof o.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(o.id) ? o.id : `call_${i + 1}`, name, arguments: args });
  }
  if (!text && !toolCalls.length) throw new AiError('invalid_response', 'The AI provider returned an empty answer.');
  return { text: text.trim().slice(0, 8000), toolCalls, usage: u };
}
