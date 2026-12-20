import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, type Schema } from './schema';

// The tool catalog is the contract between this server and the Petali desktop app. The SAME file ships in app/alex-tool-catalog.json (a test keeps them identical).
// A tool exists only if it is listed here AND implemented by trusted code on the other side; the model can name nothing else.
export type ToolKind = 'read' | 'change' | 'external';
export type Tool = { name: string; description: string; kind: ToolKind; executor: 'client' | 'server'; confirm: 'none' | 'sensitive' | 'always'; parameters: Schema; navigation?: boolean; protectedForManagedAccounts?: boolean };

const file = JSON.parse(readFileSync(join(__dirname, 'tool-catalog.json'), 'utf8')) as { version: number; tools: Tool[] };
export const CATALOG_VERSION = file.version;
export const TOOLS: readonly Tool[] = Object.freeze(file.tools);
const byName = new Map(TOOLS.map((t) => [t.name, t]));
export const getTool = (name: string): Tool | undefined => byName.get(name);
export const isReadTool = (t: Tool) => t.kind === 'read';
export const isChangeTool = (t: Tool) => t.kind !== 'read';

// What the model is told about the tools (OpenAI-style function definitions, accepted by Workers AI models with function calling).
export function toolDefinitions(names?: readonly string[]) {
  return TOOLS.filter((t) => !names || names.includes(t.name)).map((t) => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

export type ValidatedCall = { ok: true; tool: Tool; args: Record<string, unknown> } | { ok: false; error: string };
export function validateCall(name: unknown, rawArgs: unknown): ValidatedCall {
  if (typeof name !== 'string') return { ok: false, error: 'tool name missing' };
  const tool = getTool(name); if (!tool) return { ok: false, error: `unknown tool "${name.slice(0, 40)}"` };
  let args: unknown = rawArgs ?? {};
  if (typeof args === 'string') { try { args = args.trim() === '' ? {} : JSON.parse(args); } catch { return { ok: false, error: 'arguments are not valid JSON' }; } }
  const r = check(tool.parameters, args);
  if (!r.ok) return { ok: false, error: r.error };
  const sem = semanticCheck(tool.name, r.value as Record<string, unknown>);
  if (sem) return { ok: false, error: sem };
  return { ok: true, tool, args: r.value as Record<string, unknown> };
}

// Rules a schema cannot express.
function semanticCheck(name: string, a: Record<string, unknown>): string | null {
  if (name === 'set_theme') {
    if (a['mode'] !== 'auto' && (a['nightFrom'] !== undefined || a['nightTo'] !== undefined)) return 'night times only apply to automatic mode';
    if (a['nightFrom'] !== undefined && a['nightFrom'] === a['nightTo']) return 'nightFrom and nightTo must differ';
  }
  if (name === 'set_display_preferences' && Object.keys(a).length === 0) return 'nothing to change';
  if (name === 'set_display_preferences' && typeof a['goalHours'] === 'number' && (a['goalHours'] * 2) % 1 !== 0) return 'goalHours must be a multiple of 0.5';
  if (name === 'set_notifications' && a['enabled'] === undefined && !(Array.isArray(a['types']) && a['types'].length)) return 'nothing to change';
  if (name === 'set_dashboard_widgets' && !((Array.isArray(a['remove']) && a['remove'].length) || (Array.isArray(a['add']) && a['add'].length))) return 'nothing to change';
  return null;
}
