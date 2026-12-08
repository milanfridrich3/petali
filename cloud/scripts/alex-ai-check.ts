// Checks the REAL Cloudflare Workers AI connection with the credentials in the environment:   npm run alex:ai-check
// It sends ONE tiny request (about 1 neuron), prints whether the model answered and whether it can call a tool, and never prints the token.
// Run it on your own computer or in a Render shell AFTER you have set CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN and (optionally) ALEX_AI_MODEL.
import { loadConfig } from '../src/config/env';
import { createCloudflareAi, AiError } from '../src/modules/alex/cloudflare-ai';
import { toolDefinitions } from '../src/modules/alex/catalog';

async function main(): Promise<void> {
  const config = loadConfig({ ...process.env, DATABASE_URL: process.env['DATABASE_URL'] ?? 'postgres://unused/unused', JWT_ACCESS_SECRET: process.env['JWT_ACCESS_SECRET'] ?? 'x'.repeat(40) } as NodeJS.ProcessEnv);
  const ai = createCloudflareAi(config.assistant.ai);
  if (!ai.configured) { console.error('NOT CONFIGURED: set CLOUDFLARE_ACCOUNT_ID (32 hex characters) and CLOUDFLARE_API_TOKEN.'); process.exit(2); }
  console.log(`Model: ${ai.model}`);
  try {
    const a = await ai.chat({ messages: [{ role: 'user', content: 'Reply with the single word: ready' }], maxTokens: 16 });
    console.log(`1. Text answer: OK (${a.text.slice(0, 40)})`);
    const b = await ai.chat({ messages: [{ role: 'system', content: 'You are Alex. Use tools to answer questions about the app.' }, { role: 'user', content: 'Which Petali version and edition is installed?' }], tools: toolDefinitions(['get_app_info', 'get_settings']), maxTokens: 64 });
    console.log(b.toolCalls.length ? `2. Tool calling: OK (${b.toolCalls.map((t) => t.name).join(', ')})` : '2. Tool calling: the model answered in text instead of calling a tool. Try another model with function calling (see PETALI-ALEX.md).');
    process.exit(0);
  } catch (err) {
    if (err instanceof AiError) { console.error(`FAILED (${err.code}): ${err.message}`); process.exit(1); }
    console.error('FAILED: unexpected error'); process.exit(1);
  }
}
void main();
