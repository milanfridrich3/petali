import type { Lang } from './knowledge';

// Alex's conversational layer (1.7.0 final improvements). A greeting, a "thanks" or a "how are you?" is answered HERE, instantly and without an AI request:
//   * it costs no Neurons and no provider call, and it can never trigger a tool (a model asked to answer "Hello" with a full tool catalogue sometimes does);
//   * it works the same in AI mode and in Core mode, for adults and for child accounts;
//   * it answers in the language the person WROTE (a Czech app with an English "hello" gets an English answer), and falls back to the app language for neutral words.
// It is deliberately narrow. The whole message must consist of small-talk phrases (plus fillers such as "Alex" or "there"); anything with a real request in it,
// even "hello, my CPU is hot", is NOT small talk and goes through the normal flow, so no question is ever swallowed. Words that can also be the answer to a question Alex
// just asked ("ok", "yes") are only treated as small talk when Alex's previous message did not ask something.
export type SmallTalkKind = 'greeting' | 'howareyou' | 'thanks' | 'bye' | 'identity' | 'help' | 'ack' | 'unclear';
export type SmallTalkContext = { lastAssistantText: string | null; assistantTurns: number; mode: 'ai' | 'core' };
export type SmallTalkReply = { text: string; lang: Lang; kinds: SmallTalkKind[] };

const fold = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Phrases are matched on the folded text with punctuation removed and letters repeated 3+ times collapsed ("heyyyy" -> "hey"). Longest phrase first.
type Phrase = { p: string; kind: SmallTalkKind; lang: Lang | null; part?: 'morning' | 'afternoon' | 'evening' | 'night' };
const PHRASES: Phrase[] = ([
  // greetings
  ...['hello', 'hi', 'hey', 'hiya', 'howdy', 'greetings', 'yo', 'hallo', 'hej', 'heya', 'hey hey', 'good day'].map((p): Phrase => ({ p, kind: 'greeting', lang: 'en' })),
  { p: 'good morning', kind: 'greeting', lang: 'en', part: 'morning' }, { p: 'morning', kind: 'greeting', lang: 'en', part: 'morning' },
  { p: 'good afternoon', kind: 'greeting', lang: 'en', part: 'afternoon' }, { p: 'good evening', kind: 'greeting', lang: 'en', part: 'evening' }, { p: 'evening', kind: 'greeting', lang: 'en', part: 'evening' },
  ...['ahoj', 'ahojky', 'cau', 'cus', 'nazdar', 'zdar', 'zdravim', 'cest', 'dobry den', 'dobry', 'cauky', 'ahojte'].map((p): Phrase => ({ p, kind: 'greeting', lang: 'cs' })),
  { p: 'dobre rano', kind: 'greeting', lang: 'cs', part: 'morning' }, { p: 'dobre odpoledne', kind: 'greeting', lang: 'cs', part: 'afternoon' }, { p: 'dobry vecer', kind: 'greeting', lang: 'cs', part: 'evening' },
  // how are you
  ...['how are you', 'how are you doing', 'how are you today', 'how are things', 'how is it going', 'hows it going', 'how its going', 'how do you do', 'whats up', 'what is up', 'sup', 'how have you been', 'are you ok', 'are you okay'].map((p): Phrase => ({ p, kind: 'howareyou', lang: 'en' })),
  ...['jak se mas', 'jak se vede', 'jak se dari', 'jak to jde', 'jak je', 'jak jsi na tom', 'co noveho', 'jak se citis', 'jak se mate'].map((p): Phrase => ({ p, kind: 'howareyou', lang: 'cs' })),
  // thanks
  ...['thanks', 'thank you', 'thank you very much', 'thanks a lot', 'many thanks', 'thx', 'thank u', 'cheers', 'much appreciated', 'appreciate it'].map((p): Phrase => ({ p, kind: 'thanks', lang: 'en' })),
  ...['dekuji', 'dekuju', 'diky', 'dik', 'moc dekuji', 'moc diky', 'velke diky', 'dikes', 'dekujeme'].map((p): Phrase => ({ p, kind: 'thanks', lang: 'cs' })),
  // goodbye
  ...['bye', 'goodbye', 'good bye', 'see you', 'see you later', 'see ya', 'cya', 'later', 'good night', 'take care', 'bye bye'].map((p): Phrase => ({ p, kind: 'bye', lang: 'en' })),
  ...['nashledanou', 'na shledanou', 'papa', 'dobrou noc', 'mej se', 'mejte se', 'zatim', 'zatim ahoj', 'tak zatim'].map((p): Phrase => ({ p, kind: 'bye', lang: 'cs' })),
  // who / what are you
  ...['who are you', 'what are you', 'what is your name', 'whats your name', 'your name', 'are you a bot', 'are you a robot', 'are you an ai', 'are you ai', 'are you human', 'are you a human', 'are you real', 'are you a person', 'introduce yourself'].map((p): Phrase => ({ p, kind: 'identity', lang: 'en' })),
  ...['kdo jsi', 'kdo jsi ty', 'co jsi', 'co jsi zac', 'jak se jmenujes', 'jake je tvoje jmeno', 'jsi robot', 'jsi bot', 'jsi ai', 'jsi umela inteligence', 'jsi clovek', 'ty jsi clovek', 'predstav se'].map((p): Phrase => ({ p, kind: 'identity', lang: 'cs' })),
  // what can you do / help
  ...['help', 'help me', 'i need help', 'can you help', 'can you help me', 'what can you do', 'what can you help with', 'what can you help me with', 'how can you help', 'how can you help me', 'what do you do', 'what do you know', 'what can i ask', 'what can i ask you'].map((p): Phrase => ({ p, kind: 'help', lang: 'en' })),
  ...['pomoc', 'pomoz mi', 'pomuzes mi', 'potrebuji pomoc', 'potrebuju pomoc', 'napoveda', 'co umis', 'co vsechno umis', 's cim mi pomuzes', 's cim umis pomoct', 'co se te mohu zeptat', 'co se te muzu zeptat', 'k cemu jsi', 'jak mi muzes pomoct'].map((p): Phrase => ({ p, kind: 'help', lang: 'cs' })),
  // short acknowledgements (only when Alex did not just ask something)
  ...['alright', 'all right', 'great', 'cool', 'nice', 'good', 'fine', 'got it', 'i see', 'understood', 'perfect', 'awesome', 'sure thing', 'sounds good'].map((p): Phrase => ({ p, kind: 'ack', lang: 'en' })),
  ...['ok', 'okay', 'k', 'kk'].map((p): Phrase => ({ p, kind: 'ack', lang: null })),
  ...['dobre', 'dobra', 'fajn', 'jasne', 'rozumim', 'super', 'supr', 'parada', 'v poradku', 'okej', 'ok dobre', 'chapu', 'vyborne', 'skvele'].map((p): Phrase => ({ p, kind: 'ack', lang: 'cs' })),
] as Phrase[]).sort((a, b) => b.p.length - a.p.length);

// Words that may appear around small talk without changing its meaning.
const FILLERS = new Set(['alex', 'there', 'again', 'everyone', 'all', 'petali', 'prosim', 'please', 'tam', 'a', 'and', 'so', 'then', 'taky', 'also', 'too', 'much', 'very', 'moc', 'hodne', 'you', 'ti', 'vam']);
const WAVES = /^[\s\u{1F44B}\u{1F642}\u{1F600}-\u{1F60A}\u{1F917}\u{263A}\u{FE0F}]+$/u;

function normalize(text: string): string {
  return fold(text).replace(/['\u2019]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/([a-z])\1{2,}/g, '$1').replace(/\s+/g, ' ').trim();
}

// Splits the normalized text into small-talk phrases. Returns null as soon as something that is not small talk (or a filler) is found.
function parse(norm: string): Phrase[] | null {
  const found: Phrase[] = []; let rest = norm;
  for (let guard = 0; guard < 8 && rest.length > 0; guard += 1) {
    const hit = PHRASES.find((x) => rest === x.p || rest.startsWith(`${x.p} `));
    if (hit) { found.push(hit); rest = rest.slice(hit.p.length).trim(); continue; }
    const word = rest.split(' ')[0] as string;
    if (FILLERS.has(word)) { rest = rest.slice(word.length).trim(); continue; }
    return null;
  }
  return rest.length === 0 && found.length > 0 ? found : null;
}

type Variants = Record<Lang, string[]>;
const pick = (v: string[], seed: number): string => v[Math.abs(seed) % v.length] as string;

const GREET: Variants = { en: ['Hello!', 'Hi there!', 'Hey!'], cs: ['Ahoj!', 'Dobrý den!', 'Zdravím!'] };
const GREET_PART: Record<NonNullable<Phrase['part']>, Variants> = {
  morning: { en: ['Good morning!'], cs: ['Dobré ráno!'] }, afternoon: { en: ['Good afternoon!'], cs: ['Dobré odpoledne!'] },
  evening: { en: ['Good evening!'], cs: ['Dobrý večer!'] }, night: { en: ['Good night!'], cs: ['Dobrou noc!'] },
};
const AGAIN: Variants = { en: ['Hello again!', 'Hi again!'], cs: ['Ahoj znovu!', 'Jsem tu.'] };
const HRU: Variants = {
  en: ["I'm doing well, thank you for asking!", "All good here, thanks for asking!"],
  cs: ['Mám se dobře, děkuji za optání!', 'Všechno v pořádku, děkuji, že se ptáš!'],
};
const INVITE: Variants = {
  en: ['What can I help you with?', 'What would you like to do with Petali today?', 'How can I help?'],
  cs: ['S čím ti můžu pomoct?', 'Co chceš v Petali dnes řešit?', 'Jak ti mohu pomoci?'],
};
const THANKS: Variants = { en: ["You're welcome! Tell me if you need anything else.", "Happy to help! I'm here if something else comes up."], cs: ['Rádo se stalo! Kdyby cokoli, napiš.', 'Není zač! Kdyby ses chtěl(a) na něco zeptat, jsem tady.'] };
const BYE: Variants = { en: ['Goodbye! I will be here whenever you need me.', 'See you later! Take care.'], cs: ['Na shledanou! Jsem tu, kdykoli budeš potřebovat.', 'Měj se hezky! Kdyby něco, jsem tady.'] };
const ACK: Variants = { en: ['Great. Ask me anything else about Petali whenever you like.', 'Alright. I am here if you need anything else.'], cs: ['Fajn. Kdykoli se mi můžeš zeptat na cokoli kolem Petali.', 'Dobře. Kdyby cokoli, jsem tady.'] };
const IDENTITY: Record<'ai' | 'core', Variants> = {
  ai: { en: ["I'm Alex, the assistant built into Petali. I'm an AI, not a person. I can explain Petali, look at your computer's measurements and, after you confirm, change some settings for you."], cs: ['Jsem Alex, asistent zabudovaný v Petali. Jsem umělá inteligence, ne člověk. Vysvětlím ti Petali, podívám se na měření tvého počítače a po tvém potvrzení ti změním některá nastavení.'] },
  core: { en: ["I'm Alex, the assistant built into Petali. I'm an automated helper, not a person. Right now I work without AI (Core mode): I can answer common questions about Petali and point you to the right place."], cs: ['Jsem Alex, asistent zabudovaný v Petali. Jsem automatický pomocník, ne člověk. Teď pracuji bez AI (režim Core): odpovím na běžné otázky o Petali a ukážu ti, kde co najít.'] },
};
const HELP: Record<'ai' | 'core', Variants> = {
  ai: {
    en: ['I can explain how Petali works, read your computer\'s measurements (CPU, memory, temperatures, storage), help with problems such as missing sensors, and change some settings after you confirm them. Try: "How do I turn on dark mode?" or "Why is my CPU temperature missing?"'],
    cs: ['Umím vysvětlit, jak Petali funguje, přečíst měření tvého počítače (procesor, paměť, teploty, úložiště), pomoct s problémy, například s chybějícími senzory, a po tvém potvrzení změnit některá nastavení. Zkus třeba: „Jak zapnu noční režim?“ nebo „Proč mi chybí teplota procesoru?“'],
  },
  core: {
    en: ['In Core mode I can answer common questions about Petali (settings, statistics, editions, Petali ID, sync, devices, family, updates, troubleshooting) and open the right screen for you. I do not change settings in this mode. Try: "How do I turn on dark mode?"'],
    cs: ['V režimu Core odpovím na běžné otázky o Petali (nastavení, statistiky, edice, Petali ID, synchronizace, zařízení, rodina, aktualizace, řešení problémů) a otevřu ti správnou obrazovku. V tomto režimu nastavení neměním. Zkus třeba: „Jak zapnu noční režim?“'],
  },
};
const UNCLEAR: Variants = { en: ['I did not catch that. Could you write it as a short question or sentence?'], cs: ['Tomu jsem nerozuměl. Napiš to prosím jako krátkou otázku nebo větu.'] };

export function smallTalk(text: string, appLang: Lang, ctx: SmallTalkContext): SmallTalkReply | null {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 80) return null;
  const seed = ctx.assistantTurns * 7 + trimmed.length;
  const asked = ctx.lastAssistantText !== null && ctx.lastAssistantText.includes('?');
  const norm = normalize(trimmed);
  if (norm.length === 0) {
    // Only punctuation or symbols: a wave is a greeting; anything else deserves a polite request to rephrase, not silence and not an AI call.
    if (WAVES.test(trimmed)) { const l = appLang; return { text: `${pick(ctx.assistantTurns > 0 ? AGAIN[l] : GREET[l], seed)} ${pick(INVITE[l], seed)}`, lang: l, kinds: ['greeting'] }; }
    return /^[\s?!.\u2026]+$/.test(trimmed) ? { text: pick(UNCLEAR[appLang], seed), lang: appLang, kinds: ['unclear'] } : null;
  }
  const parts = parse(norm);
  if (!parts) return null;
  // Words that may be an answer to a question Alex just asked are not small talk then ("Shall I switch it on?" - "ok").
  if (asked && parts.some((x) => x.kind === 'ack')) return null;
  // The language of the answer: the language the person wrote in (the first phrase that belongs to one), else the app language.
  const lang: Lang = parts.find((x) => x.lang !== null)?.lang ?? appLang;
  const kinds = [...new Set(parts.map((x) => x.kind))];
  const out: string[] = []; let invited = false;
  const has = (k: SmallTalkKind) => kinds.includes(k);
  if (has('greeting')) {
    const g = parts.find((x) => x.kind === 'greeting') as Phrase;
    out.push(g.part ? pick(GREET_PART[g.part][lang], seed) : pick(ctx.assistantTurns > 0 ? AGAIN[lang] : GREET[lang], seed));
  }
  if (has('howareyou')) out.push(pick(HRU[lang], seed));
  if (has('thanks')) out.push(pick(THANKS[lang], seed));
  if (has('identity')) out.push(pick(IDENTITY[ctx.mode][lang], seed));
  if (has('help')) { out.push(pick(HELP[ctx.mode][lang], seed)); invited = true; }
  if (has('ack') && out.length === 0) out.push(pick(ACK[lang], seed));
  if (has('bye')) out.push(pick(BYE[lang], seed));
  const closes = has('thanks') || has('bye') || has('ack') || has('help');
  if (!invited && !closes) out.push(pick(INVITE[lang], seed));
  return { text: out.join(' '), lang, kinds };
}
