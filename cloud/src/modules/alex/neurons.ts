// Workers AI "Neurons" accounting for Alex (1.7.0 final corrections).
//
// WHAT CLOUDFLARE EXPOSES (checked against developers.cloudflare.com/workers-ai/platform/pricing, last updated 11 Dec 2026):
//   * Neurons are the billing unit; the page states that per-model unit prices (per million tokens) are "equivalent" to the Neuron prices and lists both.
//   * A /ai/run response reports TOKEN usage (usage.prompt_tokens / usage.completion_tokens) but NOT a Neuron count. The only place that shows consumed Neurons is the
//     account-level dashboard / analytics (the whole account, per model), which cannot say which Petali user caused what.
//   * The free allocation is 10,000 Neurons per day for the whole account and "all limits reset daily at 00:00 UTC".
// THEREFORE a per-user Neuron figure cannot be READ from Cloudflare. What can be done honestly, and what this module does: take the token counts the provider reports
// for each request and convert them with Cloudflare's published Neurons-per-million-tokens rate of the configured model. This is a deterministic CALCULATION from
// provider-reported usage, not a measurement of Cloudflare's own meter, and the API says so (estimated: true). It is exact only as long as the rate table matches
// Cloudflare's current prices, which is why a model without a verified rate is refused at start-up unless the operator supplies both rates explicitly.
// Nothing here invents a value: a call whose response has no usage numbers is charged its RESERVATION (the worst case it could have cost) and counted as unmetered.
//
// Arithmetic is integer: 1 Neuron = 1000 milli-Neurons; cost = ceil((promptTokens * inRate + completionTokens * outRate) / 1000) milli-Neurons.
export type NeuronRates = { input: number; output: number };      // Neurons per MILLION tokens

// Neurons per million (input, output) tokens, copied from the pricing page above (LLM section, text models only).
export const VERIFIED_RATES: Readonly<Record<string, NeuronRates>> = Object.freeze({
  '@cf/meta/llama-3.2-1b-instruct': { input: 2457, output: 18252 },
  '@cf/meta/llama-3.2-3b-instruct': { input: 4625, output: 30475 },
  '@cf/meta/llama-3.1-8b-instruct-fp8-fast': { input: 4119, output: 34868 },
  '@cf/meta/llama-3.2-11b-vision-instruct': { input: 4410, output: 61493 },
  '@cf/meta/llama-3.1-70b-instruct-fp8-fast': { input: 26668, output: 204805 },
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast': { input: 26668, output: 204805 },
  '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b': { input: 45170, output: 443756 },
  '@cf/mistral/mistral-7b-instruct-v0.1': { input: 10000, output: 17300 },
  '@cf/mistralai/mistral-small-3.1-24b-instruct': { input: 31876, output: 50488 },
  '@cf/meta/llama-3.1-8b-instruct': { input: 25608, output: 75147 },
  '@cf/meta/llama-3.1-8b-instruct-fp8': { input: 13778, output: 26128 },
  '@cf/meta/llama-3.1-8b-instruct-awq': { input: 11161, output: 24215 },
  '@cf/meta/llama-3-8b-instruct': { input: 25608, output: 75147 },
  '@cf/meta/llama-3-8b-instruct-awq': { input: 11161, output: 24215 },
  '@cf/meta/llama-4-scout-17b-16e-instruct': { input: 24545, output: 77273 },
  '@cf/google/gemma-3-12b-it': { input: 31371, output: 50560 },
  '@cf/google/gemma-4-26b-a4b-it': { input: 9091, output: 27273 },
  '@cf/qwen/qwq-32b': { input: 60000, output: 90909 },
  '@cf/qwen/qwen3-30b-a3b-fp8': { input: 4625, output: 30475 },
  '@cf/openai/gpt-oss-120b': { input: 31818, output: 68182 },
  '@cf/openai/gpt-oss-20b': { input: 18182, output: 27273 },
  '@cf/ibm-granite/granite-4.0-h-micro': { input: 1542, output: 10158 },
  '@cf/zai-org/glm-4.7-flash': { input: 5500, output: 36400 },
});

export const RATES_SOURCE = 'https://developers.cloudflare.com/workers-ai/platform/pricing/ (11 December 2026)';

export function resolveRates(model: string, override?: { input?: number | undefined; output?: number | undefined }): NeuronRates | null {
  if (override && override.input !== undefined && override.output !== undefined) return { input: override.input, output: override.output };
  return VERIFIED_RATES[model] ?? null;
}

export const costMilli = (promptTokens: number, completionTokens: number, r: NeuronRates): number => Math.ceil((Math.max(0, promptTokens) * r.input + Math.max(0, completionTokens) * r.output) / 1000);

// Worst case of one call, reserved BEFORE it is made: every request character could be a token's worth of cost (a deliberately pessimistic 1 token per 2 characters
// for prompt text including the tool catalogue) plus the largest answer the call may produce (max_tokens).
export const reserveMilli = (requestChars: number, maxOutputTokens: number, r: NeuronRates): number => costMilli(Math.ceil(requestChars / 2), maxOutputTokens, r);

export const toNeurons = (milli: number): number => Math.round(milli) / 1000;
