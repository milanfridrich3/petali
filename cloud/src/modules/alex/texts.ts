import type { Lang } from './knowledge';

// Messages written by TRUSTED server code (never by the model): the answer after a cancel, after an execution, notices. They only state facts that were reported
// back by the desktop (verified) or decided by the server; the AI model's opinion of how it went is never used.
export type OpResult = { opId: string; ok: boolean; verified?: boolean; code?: string };
export type Operation = { opId: string; tool: string; args: Record<string, unknown> };

const TITLES: Record<string, Record<Lang, string>> = {
  set_theme: { cs: 'vzhled', en: 'appearance' }, set_language: { cs: 'jazyk', en: 'language' }, set_effects: { cs: 'animace', en: 'animations' }, set_display_preferences: { cs: 'zobrazení', en: 'display preferences' },
  set_notifications: { cs: 'oznámení', en: 'notifications' }, set_startup: { cs: 'spuštění s Windows', en: 'start with Windows' }, set_app_tracking: { cs: 'sledování aplikací', en: 'app tracking' },
  set_dashboard_widgets: { cs: 'plocha', en: 'dashboard' }, email_conversation_summary: { cs: 'e-mail se shrnutím', en: 'email summary' },
};
export const titleOf = (tool: string, lang: Lang) => (TITLES[tool]?.[lang] ?? tool);

export function cancelledMessage(lang: Lang): string { return lang === 'cs' ? 'Rozumím, nic jsem nezměnil.' : 'Understood, I changed nothing.'; }
export function expiredMessage(lang: Lang): string { return lang === 'cs' ? 'Návrh vypršel a nic se nezměnilo. Řekni mi to prosím znovu a připravím nový.' : 'That proposal expired and nothing was changed. Ask me again and I will prepare a new one.'; }
export function modeNotice(to: 'ai' | 'core', reason: string, lang: Lang): string {
  if (to === 'ai') return lang === 'cs' ? 'Alex je zpět v režimu AI.' : 'Alex is back in AI mode.';
  const why: Record<string, Record<Lang, string>> = {
    daily_limit: { cs: 'dnešní limit AI je vyčerpán', en: 'the daily AI limit is used up' }, not_configured: { cs: 'AI není nastavena', en: 'AI is not configured' },
    provider_quota: { cs: 'denní kapacita poskytovatele AI je vyčerpána', en: 'the AI provider\'s daily capacity is used up' }, provider_error: { cs: 'poskytovatel AI je dočasně nedostupný', en: 'the AI provider is temporarily unavailable' },
    capacity: { cs: 'dnešní celková kapacita AI je vyčerpána', en: 'today\'s overall AI capacity is used up' }, child_account: { cs: 'pro dětský účet se AI nepoužívá', en: 'AI is not used for child accounts' },
  };
  const r = why[reason]?.[lang] ?? (lang === 'cs' ? 'AI není k dispozici' : 'AI is not available');
  return lang === 'cs' ? `Alex nyní pracuje v režimu Core (bez AI): ${r}. Umím běžné otázky o Petali, ale nic za tebe neměním.` : `Alex is now working in Core mode (no AI): ${r}. I can answer common questions about Petali but I will not change anything for you.`;
}

// After execution: exactly what the desktop reported, per operation.
export function resultMessage(ops: Operation[], results: OpResult[], lang: Lang): { text: string; status: 'succeeded' | 'partial' | 'failed' } {
  const by = new Map(results.map((r) => [r.opId, r]));
  const ok: string[] = []; const unverified: string[] = []; const failed: string[] = [];
  for (const op of ops) {
    const r = by.get(op.opId); const name = titleOf(op.tool, lang);
    if (!r) failed.push(`${name} (${lang === 'cs' ? 'bez výsledku' : 'no result'})`);
    else if (r.ok && r.verified) ok.push(name);
    else if (r.ok) unverified.push(name);
    else failed.push(r.code ? `${name} (${r.code})` : name);
  }
  const cs = lang === 'cs'; const parts: string[] = [];
  if (ok.length) parts.push(cs ? `Hotovo a ověřeno: ${ok.join(', ')}.` : `Done and verified: ${ok.join(', ')}.`);
  if (unverified.length) parts.push(cs ? `Provedeno, ale výsledek se nepodařilo ověřit: ${unverified.join(', ')}.` : `Applied, but the result could not be verified: ${unverified.join(', ')}.`);
  if (failed.length) parts.push(cs ? `Nepodařilo se: ${failed.join(', ')}. Ostatní nastavení zůstala beze změny.` : `Did not work: ${failed.join(', ')}. Your other settings were left as they were.`);
  const status = failed.length === 0 && unverified.length === 0 ? 'succeeded' : ok.length === 0 && unverified.length === 0 ? 'failed' : 'partial';
  return { text: parts.join('\n'), status };
}
