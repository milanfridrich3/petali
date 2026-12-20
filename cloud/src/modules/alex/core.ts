import { KNOWLEDGE, SECTION_LABELS, matchEntries, type Entry, type Lang, type Section } from './knowledge';

// Alex Core: the deterministic fallback. No AI request is ever made here. It answers from the curated knowledge base, points to the right screen, and for hardware
// questions it asks the desktop to READ the real measurements and then prints only what was measured. It never changes anything and never invents a value.
export type CoreRead = { tool: 'get_system_snapshot' | 'get_petali_resource_usage' | 'get_app_info'; then: 'system' | 'petali' | 'app' };
export type Suggestion = { label: string; tool: 'navigate_to'; args: { section: Section } };
export type CoreReply = { text: string; suggestions: Suggestion[]; read?: CoreRead };

const ACTION_WORDS: Record<Lang, string[]> = { cs: ['zapn', 'vypn', 'zmen', 'nastav ', 'nastavit', 'odstran', 'pridej', 'prepn'], en: ['turn on', 'turn off', 'enable', 'disable', 'change', 'set ', 'switch', 'remove', 'add '] };
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const READS: Record<NonNullable<Entry['relatedRead']>, CoreRead> = { system: { tool: 'get_system_snapshot', then: 'system' }, petali: { tool: 'get_petali_resource_usage', then: 'petali' }, app: { tool: 'get_app_info', then: 'app' } };

export function coreRespond(text: string, lang: Lang): CoreReply {
  const t = fold(text).trim();
  if (t.length === 0) return { text: lang === 'cs' ? 'Napiš mi, s čím pomoci.' : 'Tell me what you need help with.', suggestions: [] };
  const hits = matchEntries(text, lang, 2);
  const wantsAction = ACTION_WORDS[lang].some((w) => t.includes(w));
  if (!hits.length) {
    const topics = lang === 'cs' ? 'nastavení (vzhled, jazyk, oznámení, plocha), statistiky, edice Full a Lite, Petali ID, synchronizace, zařízení, rodina, aktualizace a řešení problémů' : 'settings (appearance, language, notifications, dashboard), statistics, the Full and Lite editions, Petali ID, sync, devices, family, updates and troubleshooting';
    const lead = lang === 'cs' ? 'Tomu jsem bohužel nerozuměl.' : 'I am sorry, I did not understand that.';
    const note = lang === 'cs' ? 'Teď pracuji v režimu Core (bez AI), takže rozumím jen běžným tématům: ' : 'I am working in Core mode (no AI) right now, so I understand common topics only: ';
    const tip = lang === 'cs' ? 'Zkus to prosím napsat jinak, třeba „Jak zapnu noční režim?“ nebo „Proč nevidím teplotu procesoru?“' : 'Try rephrasing it, for example "How do I turn on dark mode?" or "Why can\'t I see the CPU temperature?"';
    return { text: `${lead} ${note}${topics}.\n\n${tip}`, suggestions: [{ label: SECTION_LABELS.settings[lang], tool: 'navigate_to', args: { section: 'settings' } }] };
  }
  const main = hits[0] as Entry;
  const parts = [main.answer[lang]];
  if (wantsAction && main.sections?.length) parts.push(lang === 'cs' ? 'V režimu Core nastavení sám neměním; můžu ti ale otevřít správné místo.' : 'In Core mode I do not change settings myself, but I can open the right place for you.');
  const sections = [...new Set(hits.flatMap((h) => h.sections ?? []))].slice(0, 3);
  const reply: CoreReply = { text: parts.join('\n\n'), suggestions: sections.map((s) => ({ label: SECTION_LABELS[s][lang], tool: 'navigate_to' as const, args: { section: s } })) };
  if (main.relatedRead) reply.read = READS[main.relatedRead];
  return reply;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const rec = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

// Prints ONLY what the desktop measured. A missing value is said to be unavailable; nothing is estimated or diagnosed.
export function coreSummarize(then: CoreRead['then'], data: unknown, lang: Lang): string {
  const d = rec(data); const cs = lang === 'cs'; const lines: string[] = []; const unavailable: string[] = [];
  if (then === 'app') {
    const edition = d['edition'] === 'lite' ? 'Lite' : 'Full';
    lines.push(cs ? `Petali ${String(d['version'] ?? '?')}, edice ${edition}.` : `Petali ${String(d['version'] ?? '?')}, ${edition} edition.`);
    if (d['limitedMonitoring'] === true) lines.push(cs ? 'Monitorování je omezené: bez senzorů teplot a ventilátorů.' : 'Monitoring is limited: no temperature and fan sensors.');
    return lines.join('\n');
  }
  if (then === 'petali') {
    const mb = num(d['memoryMb']); const cpu = num(d['cpuPercent']);
    if (mb !== null) lines.push(cs ? `Petali právě používá asi ${Math.round(mb)} MB paměti.` : `Petali is currently using about ${Math.round(mb)} MB of memory.`); else unavailable.push(cs ? 'paměť Petali' : 'Petali memory');
    if (cpu !== null) lines.push(cs ? `Vytížení procesoru Petali: ${cpu.toFixed(1)} %.` : `Petali CPU use: ${cpu.toFixed(1)}%.`); else unavailable.push(cs ? 'procesor Petali' : 'Petali CPU');
  } else {
    const cpu = rec(d['cpu']); const mem = rec(d['memory']); const gpu = rec(d['gpu']); const sto = rec(d['storage']); const tmp = rec(d['temperatures']); const fans = rec(d['fans']);
    const add = (v: number | null, ok: string, ko: string) => { if (v !== null) lines.push(ok); else unavailable.push(ko); };
    add(num(cpu['loadPercent']), cs ? `Procesor: vytížení ${num(cpu['loadPercent'])} %.` : `CPU: ${num(cpu['loadPercent'])}% load.`, cs ? 'vytížení procesoru' : 'CPU load');
    add(num(mem['percent']), cs ? `Paměť RAM: ${num(mem['usedGb'])} z ${num(mem['totalGb'])} GB (${num(mem['percent'])} %).` : `RAM: ${num(mem['usedGb'])} of ${num(mem['totalGb'])} GB (${num(mem['percent'])}%).`, 'RAM');
    add(num(tmp['cpuC']), cs ? `Teplota procesoru: ${num(tmp['cpuC'])} °C.` : `CPU temperature: ${num(tmp['cpuC'])} °C.`, cs ? 'teplota procesoru' : 'CPU temperature');
    add(num(tmp['gpuC']) ?? num(gpu['temperatureC']), cs ? `Teplota grafiky: ${num(tmp['gpuC']) ?? num(gpu['temperatureC'])} °C.` : `GPU temperature: ${num(tmp['gpuC']) ?? num(gpu['temperatureC'])} °C.`, cs ? 'teplota grafiky' : 'GPU temperature');
    add(num(sto['totalGb']), cs ? `Úložiště: ${num(sto['usedGb'])} z ${num(sto['totalGb'])} GB.` : `Storage: ${num(sto['usedGb'])} of ${num(sto['totalGb'])} GB.`, cs ? 'úložiště' : 'storage');
    add(num(fans['rpm']), cs ? `Ventilátor: ${num(fans['rpm'])} ot/min.` : `Fan: ${num(fans['rpm'])} rpm.`, cs ? 'ventilátor' : 'fan');
  }
  if (unavailable.length) lines.push(cs ? `Nedostupné na tomto počítači: ${unavailable.join(', ')}.` : `Not available on this computer: ${unavailable.join(', ')}.`);
  if (then === 'system') lines.push(cs ? 'To jsou skutečná měření. Z nich nemohu s jistotou určit závadu hardwaru.' : 'These are the real measurements. I cannot determine a hardware fault with certainty from them.');
  return lines.join('\n');
}

export const knowledgeIds = () => KNOWLEDGE.map((e) => e.id);
