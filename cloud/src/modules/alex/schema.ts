// A small, strict validator for the JSON-schema subset used by the tool catalog (object, array, string, boolean, integer, number, enum, pattern, ranges).
// It rejects anything unknown: extra properties, wrong types, out-of-range numbers. It is the server's gate for everything the model proposes.
export type Schema = {
  type?: 'object' | 'array' | 'string' | 'boolean' | 'integer' | 'number';
  properties?: Record<string, Schema>; required?: string[]; additionalProperties?: boolean;
  items?: Schema; maxItems?: number; minItems?: number; enum?: unknown[]; pattern?: string;
  minimum?: number; maximum?: number; minLength?: number; maxLength?: number; description?: string;
};
export type Checked = { ok: true; value: unknown } | { ok: false; error: string };

export function check(schema: Schema, value: unknown, path = 'arguments', depth = 0): Checked {
  if (depth > 6) return { ok: false, error: `${path}: too deeply nested` };
  if (schema.enum && !schema.enum.some((e) => e === value)) return { ok: false, error: `${path}: not one of the allowed values` };
  switch (schema.type) {
    case 'object': {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: `${path}: must be an object` };
      const obj = value as Record<string, unknown>; const props = schema.properties ?? {};
      for (const k of Object.keys(obj)) if (!(k in props)) return { ok: false, error: `${path}.${k}: unknown property` };
      for (const k of schema.required ?? []) if (!(k in obj)) return { ok: false, error: `${path}.${k}: required` };
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) { const r = check(props[k] as Schema, v, `${path}.${k}`, depth + 1); if (!r.ok) return r; out[k] = r.value; }
      return { ok: true, value: out };
    }
    case 'array': {
      if (!Array.isArray(value)) return { ok: false, error: `${path}: must be a list` };
      if (schema.maxItems !== undefined && value.length > schema.maxItems) return { ok: false, error: `${path}: too many items` };
      if (schema.minItems !== undefined && value.length < schema.minItems) return { ok: false, error: `${path}: too few items` };
      const out: unknown[] = [];
      for (let i = 0; i < value.length; i += 1) { const r = check(schema.items ?? {}, value[i], `${path}[${i}]`, depth + 1); if (!r.ok) return r; out.push(r.value); }
      return { ok: true, value: out };
    }
    case 'string': {
      if (typeof value !== 'string') return { ok: false, error: `${path}: must be text` };
      if (schema.maxLength !== undefined && value.length > schema.maxLength) return { ok: false, error: `${path}: too long` };
      if (schema.minLength !== undefined && value.length < schema.minLength) return { ok: false, error: `${path}: too short` };
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) return { ok: false, error: `${path}: wrong format` };
      return { ok: true, value };
    }
    case 'boolean': return typeof value === 'boolean' ? { ok: true, value } : { ok: false, error: `${path}: must be true or false` };
    case 'integer': case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value))) return { ok: false, error: `${path}: must be a ${schema.type}` };
      if (schema.minimum !== undefined && value < schema.minimum) return { ok: false, error: `${path}: too small` };
      if (schema.maximum !== undefined && value > schema.maximum) return { ok: false, error: `${path}: too large` };
      return { ok: true, value };
    }
    default: return { ok: true, value };
  }
}

// Canonical JSON (sorted keys) so the same operations always hash the same way on the server and on the desktop.
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v !== null && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
