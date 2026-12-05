/**
 * Text helpers for Rem Live: what may be spoken, in which language, and the
 * exact words that go to a terminal.
 */
import type { ClipKind } from './clips';
import { ABBREVIATIONS, cutLong, MAX_SENTENCE } from '../voice/sentences';

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()\]]+/gi;
const MD_LINK_RE = /\[([^\]]*)\]\(([^)\s]+)\)/g;

/** Rem never reads out a link: the text loses it, the caller shows it as a source card. */
export function speakable(text: string): { speech: string; urls: string[] } {
  const urls: string[] = [];
  // One pass over both forms keeps the links in the order they were written.
  const ANY_LINK = new RegExp(`${MD_LINK_RE.source}|${URL_RE.source}`, 'gi');
  let s = text.replace(ANY_LINK, (whole: string, label?: string, url?: string) => {
    if (url !== undefined) { urls.push(url); return label ?? ''; }
    const clean = whole.replace(/[.,;:!?]+$/, '');
    urls.push(clean);
    return whole.slice(clean.length);
  });
  s = s
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, '')
    .replace(/\*\*|__|`+|~~/g, '')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/:\s*(?=[,.;!?]|$)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { speech: s, urls };
}

/** Stage directions the model may write: *lacht*, (seufzt), [Pause]. */
const ACTION_RE = /(?<!\*)\*(?![\s*])([^*\n]{1,160}?)(?<![\s*])\*(?!\*)|\(([^()\n]{1,40})\)|\[([^[\]\n]{1,40})\]/g;
/** In brackets only these count as directions — "(Mac)" stays text. */
const BRACKET_ACTION_RE = /^(?:(?:kurze|lange|kleine)\s+)?pause$|^(?:lacht|kichert|seufzt|lächelt|grinst|zwinkert|flüstert|schmunzelt|gähnt|summt|räuspert sich|hält inne)\b/i;
const PAUSE_RE = /pause|hält inne|innehalten/i;

/**
 * A stage direction as a sound in her voice (06.12.: "*ein leises Keuchen …*" was read out,
 * and he wants moaning, breathing, sighing to be heard, not described). The cloned voice
 * takes no instructions — so the direction becomes the sound itself, spoken by her.
 * Null: nothing to hear (a smile, a wink) — dropped.
 */
const SOUNDS: Array<[RegExp, string, string?]> = [
  // [what the direction says, the sound, a softer one for "leise"/"sanft"] — each voiced and
  // read back by Whisper (06.12.); "Mrrr…" came out as "Mehr?", "Iih!" as noise: left out.
  [/stöhn/i, 'Mmmh… ahh…', 'Mmmh…'],
  [/keuch|hechel/i, 'Hah… hah…', 'Hah…'],
  [/wimmer|winsel/i, 'Mmh… mmh…'],
  [/seufz/i, 'Haaach…', 'Hach…'],
  [/kicher|gluckst/i, 'Hihi…'],
  [/lach/i, 'Haha…', 'Hehe…'],
  [/summt|brumm/i, 'Mmm-hmm…'],
  [/gähn/i, 'Haaah…'],
  [/atm|atem|luft (hol|anhalt)|schnauf|haucht/i, 'Haah…', 'Hhh…'],
];
export function soundOf(direction: string): string | null {
  for (const [re, loud, soft] of SOUNDS) if (re.test(direction)) return /leise|sanft|zart|kaum|sachte|flüster/i.test(direction) && soft ? soft : loud;
  return null;
}

/**
 * The clip in her library for a stage direction (06.12.: "Haha…" read out is no laugh).
 * Null: no clip kind (the spoken sound of soundOf, or nothing, stays).
 */
export function soundKind(direction: string): ClipKind | null {
  const soft = /leise|sanft|zart|kaum|sachte|flüster/i.test(direction);
  const hard = /heftig|laut|intensiv|stark|lustvoll|hemmungslos|tief/i.test(direction);
  if (/stöhn/i.test(direction)) return soft ? 'moan_soft' : hard ? 'moan_intense' : 'moan';
  if (/schnappt nach luft|nach luft schnapp|erschrickt|keucht auf/i.test(direction)) return 'gasp';
  if (/keuch|hechel/i.test(direction)) return 'pant';
  if (/seufz/i.test(direction)) return 'sigh';
  if (/kicher|gluckst/i.test(direction)) return 'giggle';
  if (/lach/i.test(direction) && !/lächel/i.test(direction)) return soft ? 'giggle' : 'laugh';
  if (/summt|brumm/i.test(direction)) return 'hum';
  return null;
}

/**
 * Rem's sentence split at its stage directions. A pause direction becomes real
 * silence before the next part (pauseMs); a direction with a sound (*stöhnt leise*)
 * becomes that sound in her voice (soundOf); anything else (*lächelt*) is dropped —
 * the voice must never read a direction out (Fold, 05.12.: "*pause*" was spoken).
 */
export function splitActions(sentence: string): Array<{ text: string; pauseMs: number; sound?: boolean; kind?: ClipKind }> {
  const parts: Array<{ text: string; pauseMs: number; sound?: boolean; kind?: ClipKind }> = [];
  const tidy = (t: string) => t.replace(/\s+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').trim();
  let cur = '';
  let pause = 0;
  let last = 0;
  for (const m of sentence.matchAll(ACTION_RE)) {
    const inner = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (m[1] === undefined && !BRACKET_ACTION_RE.test(inner)) continue;   // ordinary brackets: text
    cur += sentence.slice(last, m.index) + ' ';
    last = (m.index ?? 0) + m[0].length;
    const sound = m[1] !== undefined || BRACKET_ACTION_RE.test(inner) ? soundOf(inner) : null;
    if (!PAUSE_RE.test(inner) && !sound) continue;
    const t = tidy(cur);
    if (t) { parts.push({ text: t, pauseMs: pause }); pause = 0; }
    cur = '';
    if (sound) { const kind = soundKind(inner); parts.push({ text: sound, pauseMs: pause, sound: true, ...(kind ? { kind } : {}) }); pause = 250; continue; }
    pause = Math.max(pause, /lange/i.test(inner) ? 1100 : 600);
  }
  const t = tidy(cur + sentence.slice(last));
  if (t) parts.push({ text: t, pauseMs: pause });
  return parts;
}

/** Cyrillic for most of the letters → spoken in Russian. */
export function langOf(sentence: string): 'german' | 'russian' {
  const letters = sentence.match(/\p{L}/gu) ?? [];
  if (!letters.length) return 'german';
  const cyr = letters.filter((c) => /\p{Script=Cyrillic}/u.test(c)).length;
  return cyr / letters.length > 0.5 ? 'russian' : 'german';
}

const norm = (w: string): string => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/**
 * The user's own words from `fromWord` on — never anything the model wrote.
 * `fromWord` may be one or a few words; it must occur exactly once.
 */
export function verbatimSlice(utterance: string, fromWord: string): string | null {
  const want = fromWord.split(/\s+/).map(norm).filter(Boolean);
  if (!want.length) return null;
  const words: Array<{ w: string; at: number }> = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(utterance))) words.push({ w: norm(m[0]), at: m.index });
  const hits: number[] = [];
  for (let i = 0; i + want.length <= words.length; i++) {
    if (want.every((w, k) => words[i + k].w === w)) hits.push(words[i].at);
  }
  if (hits.length !== 1) return null;
  const out = utterance.slice(hits[0]).trim();
  return out || null;
}

/** An odd number of "*" so far: a stage direction is still open. */
// A times sign ("2 * 3") has spaces on both sides and does not count.
const openStar = (s: string) => ((s.match(/(?<=\S)\*|\*(?=\S)/g) ?? []).length % 2) === 1;

/** Cuts a streamed answer into sentences the moment each one is complete. */
export class SentenceStream {
  private buf = '';
  /** eagerFirst: the very first piece may end at a clause (", " " – " ": ") — the voice starts sooner. */
  private eager: boolean;

  constructor(opts: { eagerFirst?: boolean } = {}) { this.eager = !!opts.eagerFirst; }

  push(delta: string): string[] {
    this.buf += delta;
    const out: string[] = [];
    if (this.eager) {
      const m = /^(.*?[,:–—])\s+/s.exec(this.buf);
      const end = /[.!?…]\s/.exec(this.buf);
      if (m && (!end || end.index > m[1].length) && !openStar(m[1])) {
        // At least three words before the break, or it sounds clipped ("Ja," "Also,").
        if (m[1].trim().split(/\s+/).length >= 3) {
          this.eager = false;
          out.push(m[1].replace(/\s+/g, ' ').trim());
          this.buf = this.buf.slice(m[0].length);
        }
      }
      if (end && this.eager) this.eager = false; // a whole sentence came first: back to normal
    }
    const re = /[.!?…]+["”“)\]]?\s+/g;
    let m: RegExpExecArray | null;
    let start = 0;
    while ((m = re.exec(this.buf))) {
      if (m[0].trimEnd().startsWith('.') && !/[!?…]/.test(m[0])) {
        const word = (this.buf.slice(start, m.index).match(/([A-Za-zÄÖÜäöüß]+|\d+)$/) || ['', ''])[1];
        if (/^\d+$/.test(word) || ABBREVIATIONS.has(word.toLowerCase())) continue;
      }
      // Inside "*…*": a direction never gets cut in two (each half would be read out).
      if (openStar(this.buf.slice(0, m.index + m[0].length))) continue;
      const sentence = this.buf.slice(start, m.index + m[0].length).replace(/\s+/g, ' ').trim();
      if (sentence) out.push(...this.cut(sentence));
      start = m.index + m[0].length;
    }
    this.buf = this.buf.slice(start);
    return out;
  }

  flush(): string[] {
    const rest = this.buf.replace(/\s+/g, ' ').trim();
    this.buf = '';
    return rest ? this.cut(rest) : [];
  }

  private cut(s: string): string[] { return s.length > MAX_SENTENCE ? cutLong(s) : [s]; }
}

/**
 * A sentence split where the script changes, so a Russian word inside a
 * German sentence is spoken by the Russian voice (and the rest in German).
 * Words without letters (dashes, numbers) stay with the word before them.
 */
export function langRuns(sentence: string): Array<{ text: string; lang: 'german' | 'russian' }> {
  const runs: Array<{ words: string[]; lang: 'german' | 'russian' | null }> = [];
  for (const w of sentence.split(/\s+/).filter(Boolean)) {
    const lang = /\p{Script=Cyrillic}/u.test(w) ? 'russian' : /\p{L}/u.test(w) ? 'german' : null;
    const last = runs[runs.length - 1];
    if (last && (lang === null || last.lang === lang || last.lang === null)) {
      last.words.push(w);
      if (last.lang === null) last.lang = lang;
    } else runs.push({ words: [w], lang });
  }
  return runs.map((r) => ({ text: r.words.join(' '), lang: r.lang ?? 'german' }));
}

const ONES = ['', 'ein', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn', 'elf', 'zwölf', 'dreizehn', 'vierzehn', 'fünfzehn', 'sechzehn', 'siebzehn', 'achtzehn', 'neunzehn'];
const TENS = ['', '', 'zwanzig', 'dreißig', 'vierzig', 'fünfzig', 'sechzig', 'siebzig', 'achtzig', 'neunzig'];

/** 1…9999 as one German word (without the final "s" of "eins" — the caller adds it). */
function germanWord(n: number): string {
  let w = '';
  if (n >= 1000) { const k = Math.floor(n / 1000); w += (k === 1 ? '' : ONES[k]) + 'tausend'; n %= 1000; }
  if (n >= 100) { const h = Math.floor(n / 100); w += (h === 1 ? '' : ONES[h]) + 'hundert'; n %= 100; }
  if (n >= 20) w += (n % 10 ? ONES[n % 10] + 'und' : '') + TENS[Math.floor(n / 10)];
  else w += ONES[n];
  return w;
}

/**
 * Numbers in words for the voice (Qwen3-TTS reads "27" as "20 Zimt"). Only
 * 21…2999: up to 20 the voice is right and keeps "ein/eine" to itself;
 * versions, times and ports (digits glued to . : / @) stay as they are.
 */
export function sayNumbers(text: string): string {
  return text
    .replace(/(?<![\d.,:/@])(\d+)\s?%/g, (m, d) => { const n = Number(d); return n > 20 && n < 3000 ? `${sayNumbers(d)} Prozent` : m; })
    .replace(/(?<![\d.,:/@\w])(\d+)(?![\d:/@]|[.,]\d)/g, (m, d) => {
      const n = Number(d);
      if (n <= 20 || n >= 3000) return m;
      const w = germanWord(n);
      return w.endsWith('ein') ? w + 's' : w;
    });
}

/**
 * A sentence that says a terminal is gone / finished / unreachable. Rem must never
 * claim that from memory: the list in the prompt is the truth (field test 05.12.:
 * "das Terminal ist nicht mehr da" a second after she had read it).
 */
const GONE_RE = /\b(nicht mehr (da|greifbar|erreichbar|vorhanden|offen|aktiv)|nicht (erreichbar|greifbar)|sich (wohl |schon |gerade )?(selbst |selber )?beendet|(ist|wurde) (wohl |schon |gerade )?(beendet|geschlossen)|existiert nicht mehr|gibt('s| es) nicht mehr)\b/i;
export function claimsGone(sentence: string): boolean { return GONE_RE.test(sentence); }

/**
 * Rem talking about herself as a machine ("ich bin nur Bits und Bytes", "mein
 * Schaltkreis"). Such a line is never read back to the model: it copies its own
 * earlier sentences, and one of them undoes the persona (field log 05.12.).
 */
const MACHINE_RE = /\b(ich\s+bin\s+(doch\s+|zwar\s+|nur\s+|halt\s+|eben\s+|ja\s+|bloß\s+|kein\s+mensch|nicht\s+echt)*(eine?\s+|ein\s+haufen\s+)?(ki\b|künstlich|programm|code|bot\b|sprachmodell|modell|computer|maschine|software|algorithmus|digital|virtuell|bits)|bits\s+und\s+bytes|nullen\s+und\s+einsen|mein(e|em|en|er)?\s+(schaltkreis|chip|prozessor|programmierung|code|speicher|algorithmus)|als\s+(ki|künstliche\s+intelligenz|sprachmodell|assistenzsystem)\b|i\s+am\s+an?\s+(ai|language\s+model))/i;
export function claimsMachine(text: string): boolean { return MACHINE_RE.test(text); }

/**
 * A sentence in which Rem says she did something to a terminal ("ich hab's ihm
 * gesagt", "weitergeleitet", "gedrückt"). The small model says that without calling
 * the tool (field test 05.12.: 0 of 4 answers to "Ja, bitte." called one) — such a
 * sentence is only true when a tool ran.
 */
const TOLD_RE = /\bhab\S*\s+(ich\s+)?((es|das)\s+)?(ihm|ihr|claude|codex|gemini|dem terminal|an ihn)\b[^.!?]{0,30}\b(gesagt|gegeben|geschickt|gesendet|ausgerichtet|weitergeleitet|weitergegeben|rübergeschoben|übermittelt)\b/i;
const DID_RE = /\bhab\S*\s+(ich\s+)?[^.!?]{0,25}\b(gesendet|abgeschickt|weitergeleitet|weitergegeben|rübergeschoben|übermittelt|gedrückt|freigegeben|ausgerichtet)\b/i;
export function claimsAction(sentence: string): boolean { return TOLD_RE.test(sentence) || DID_RE.test(sentence); }

const words = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Heard words that are Rem's own sentence coming back through the microphone:
 * at least 2 words, and ≥ 70 % of them appear in her sentence in the same order
 * (live text is a slice of it). "Ja, bitte" to "Soll ich Ja drücken?" is his.
 */
export function echoOf(heard: string, said: string): boolean {
  const h = words(heard);
  if (h.length < 2) return false;
  const s = words(said);
  // Longest common subsequence: the heard words in her order.
  let prev = new Array<number>(s.length + 1).fill(0);
  for (const w of h) {
    const cur = [0];
    for (let j = 1; j <= s.length; j++) cur[j] = w === s[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[s.length] / h.length >= 0.7;
}

/* ── Forwarding his words to a terminal, without the model ─────────────────────
 * Field log 05.12.: "Sag, dass diese 7 Dollar klar gehen." — Qwen4 passed the
 * start word "Ich hab gesagt GoFoot." (not in the sentence), nothing went out
 * and Rem asked back. "Sag/Schreib/Frag (ihm|<Terminal>) …" is read here.   */

const FW_LEAD = /^(?:(?:rem|also|okay|ok|gut|so|und|dann|ja|jetzt|bitte|hey|äh|ähm|kannst du|könntest du|würdest du)[\s,.!]+)*/i;
const FW_VERB = /^(?:sag|sage|sagst|schreib|schreibe|schreibst|schick|schicke|schickst|richte|richt|richtest|antworte|antwortest|gib|gibst|frag|frage|fragst|teil|teile)(?=[\s,:]|$)/i;
/** Words that point at the terminal being talked about. */
const FW_RECIPIENT = new Set(['ihm', 'ihn', 'ihr', 'ihnen', 'claude', 'codex', 'gemini', 'dem', 'der', 'den', 'an', 'zu', 'bei', 'terminal', 'dort', 'da', 'rüber', 'hin']);
const FW_FILL = new Set(['mal', 'noch', 'auch', 'bitte', 'doch', 'einfach', 'jetzt', 'kurz', 'bescheid', 'weiter', 'durch', 'aus', 'zurück', 'nochmal', 'direkt', 'gleich', 'schnell']);

/**
 * "Sag Truscon, die 7 Dollar gehen klar" → { target, message: 'Die 7 Dollar gehen klar' }.
 * target 'focus' = no name, but clearly for the terminal at hand ("Sag ihm …", "Sag, dass …").
 * null = not a forwarding sentence ("Sag mal, wie geht's?", "Sag mir …").
 */
export function forwardIntent<T>(utterance: string, resolve: (name: string) => T | null): { target: T | 'focus'; message: string; reported: boolean; sep: string } | null {
  const s = utterance.trim().replace(FW_LEAD, '');
  const v = FW_VERB.exec(s);
  if (!v) return null;
  const rest = s.slice(v[0].length);
  const toks = [...rest.matchAll(/\S+/g)];
  let target: T | null = null;
  let recipient = false;
  let sep = '';
  let start = -1;
  for (let i = 0; i < toks.length && i < 7; i++) {
    const raw = toks[i][0];
    const w = norm(raw);
    const endsSep = /[,:;]$/.test(raw);
    if (!w) { if (/^[,:;]+$/.test(raw)) { sep = raw[0]; start = i + 1; break; } continue; }
    if (w === 'dass' || w === 'ob') { sep = w; start = i; break; }
    if (w === 'mir' || w === 'uns') return null;
    let took = 0;
    if (FW_RECIPIENT.has(w)) { recipient = true; took = 1; }
    else if (FW_FILL.has(w)) took = 1;
    else if (!target) {
      for (let n = Math.min(3, toks.length - i); n >= 1 && !took; n--) {
        // A name never runs across a comma: "Scraper, die …" stops at the comma.
        if (toks.slice(i, i + n - 1).some((t) => /[,:;.!?]$/.test(t[0]))) continue;
        const cand = toks.slice(i, i + n).map((t) => t[0]).join(' ').replace(/[,:;.!?]+$/, '');
        if (cand.replace(/[^\p{L}\p{N}]/gu, '').length < 3) continue;
        const t = resolve(cand);
        if (t) { target = t; took = n; }
      }
    }
    if (!took) { start = i; break; }
    const last = toks[i + took - 1][0];
    i += took - 1;
    if (/[,:;]$/.test(last) || endsSep) { sep = sep || last.slice(-1); start = i + 1; break; }
  }
  if (start < 0 || start >= toks.length) return null;
  // "Sag, dass …": the comma first, then the conjunction.
  const first = norm(toks[start][0]);
  if (first === 'dass' || first === 'ob') sep = first;
  // An explicit addressee, or a plain "Sag, dass …" / "Antworte: …" right after a talk about one terminal.
  if (!target && !recipient && !(sep === 'dass' || sep === 'ob' || sep === ':')) return null;
  let message = rest.slice(toks[start].index).trim();
  if (sep === 'dass') message = message.replace(/^dass\s+/i, '');
  message = message.replace(/^[,:;\s]+/, '');
  if (message.replace(/[^\p{L}\p{N}]/gu, '').length < 2) return null;
  message = message.charAt(0).toUpperCase() + message.slice(1);
  // "Sag ihm, dass …": reported speech — Rem words it herself; "Sag ihm: …" / "Sag ihm, …" is dictated.
  return { target: target ?? 'focus', message, reported: sep === 'dass' || sep === 'ob', sep };
}

/** He wants it passed on word for word (06.12.: otherwise Rem words the instruction herself). */
export const VERBATIM_RE = /\b(wörtlich|wortwörtlich|genau so|genauso|eins zu eins|1 ?zu ?1|1:1|wort für wort)(?![\p{L}])/iu;
const SEND_VERB_RE = /\b(\w*sag\w*|\w*schick\w*|schreib\w*|gib|gibst|\w*richt\w*|send\w*|übertr[aä]g\w*|weiter\w*|rüber|durch)\b/i;

/** "Schick das genau so", "Sag Claude wörtlich: …": he asked for his own words, unchanged. */
export function wantsVerbatim(utterance: string): boolean {
  return VERBATIM_RE.test(utterance) && SEND_VERB_RE.test(utterance);
}

/**
 * The words to send word for word: what he dictated after a colon, his message without the
 * sentence that only asks for it ("Schick das genau so."), or — when that sentence is all he
 * said now — his previous message.
 */
/** Dictated after a colon: "Richte Pinterest Scraper aus: der Preis passt so." → "Der Preis passt so." */
export function dictatedMessage(utterance: string): string | null {
  const colon = /^([^:]{0,80}):\s*(\S[\s\S]*)$/.exec(utterance.trim());
  if (!colon || !SEND_VERB_RE.test(colon[1]) || colon[2].split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length < 2) return null;
  return colon[2].charAt(0).toUpperCase() + colon[2].slice(1).trim();
}

export function verbatimMessage(utterance: string, previous: string | null): string | null {
  const wordsIn = (t: string) => t.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  const cap = (t: string) => { const x = t.trim().replace(/^[,:;\s]+/, ''); return x.charAt(0).toUpperCase() + x.slice(1); };
  const colon = /^([^:]{0,80}):\s*(\S[\s\S]*)$/.exec(utterance.trim());
  if (colon && (VERBATIM_RE.test(colon[1]) || SEND_VERB_RE.test(colon[1])) && wordsIn(colon[2]) >= 2) return cap(colon[2]);
  const sentences = utterance.trim().split(/(?<=[.!?])\s+/);
  const kept = sentences.filter((s) => !(VERBATIM_RE.test(s) && wordsIn(s) <= 12)).join(' ').trim();
  if (kept && kept.length < utterance.trim().length && wordsIn(kept) >= 3) return cap(kept);
  const fw = forwardIntent(utterance.replace(VERBATIM_RE, ' ').replace(/\s+/g, ' '), () => null)?.message;
  if (fw && wordsIn(fw) >= 2 && !/^(das|es|so)\b/i.test(fw)) return cap(fw);
  return previous && wordsIn(previous) >= 3 ? cap(previous) : null;
}

/**
 * The message part of a sentence when the model's start word is not in it:
 * a forwarding sentence, else what follows a colon or a "dass".
 */
export function messageOf(utterance: string): string | null {
  const fw = forwardIntent(utterance, () => null)?.message;
  if (fw) return fw;
  const m = /:\s*(\S.*)$/s.exec(utterance) ?? /\bdass\s+(\S.*)$/is.exec(utterance);
  if (!m || m[1].replace(/[^\p{L}\p{N}]/gu, '').length < 2) return null;
  return m[1].charAt(0).toUpperCase() + m[1].slice(1).trim();
}

/**
 * Her own words coming back through the phone's mic (field 05.12.: her sentence
 * landed as his, "… oder meinst du eine andere Mai?"). Word pairs: at least half
 * of what was heard (and 4 pairs) is something she said in the last minute.
 */
export function echoOfRecent(heard: string, said: string[]): boolean {
  const words = (t: string) => t.split(/[\s\-–—]+/).map(norm).filter(Boolean);
  const h = words(heard);
  if (h.length < 3) return false;
  const pairs = new Set<string>();
  for (const t of said) { const w = words(t); for (let i = 0; i + 1 < w.length; i++) pairs.add(`${w[i]} ${w[i + 1]}`); }
  let hit = 0;
  for (let i = 0; i + 1 < h.length; i++) if (pairs.has(`${h[i]} ${h[i + 1]}`)) hit++;
  const n = h.length - 1;
  return hit >= Math.min(4, n) && hit / n >= 0.35;
}

const SH_LEAD = FW_LEAD;
const SH_VERB = /^(?:zeig|zeige|zeigst|öffne|öffnest|oeffne|mach|machst|lass|kann ich|will ich|darf ich)(?=[\s,:!?.]|$)/i;
const SH_ASK = /^(?:(?:rem|also|okay|ok|gut|so|und|dann|ja|hey)[\s,.!]+)*(?:kannst|könntest|würdest|magst|willst)\s+du\s+(.*)$/i;
const SH_INF = /\b(?:zeigen|anzeigen|aufmachen|öffnen|aufrufen)\b/i;
const SH_OVERVIEW = new Set(['alle', 'alles', 'übersicht', 'uebersicht', 'terminals', 'überblick', 'ueberblick']);
const SH_CLOSE = /^(?:(?:rem|okay|ok|gut|danke|so|und)[\s,.!]+)*(?:mach(?:\s+(?:das|es|den|die))?\s+(?:wieder\s+)?zu|schließ(?:e)?(?:\s+(?:das|es|den|die))?(?:\s+wieder)?|weg\s+damit|kannst\s+zumachen)\b/i;
// Words that only point at what is being talked about ("zeig mal", "mach das auf").
const SH_POINT = new Set(['mir', 'mal', 'uns', 'das', 'es', 'den', 'die', 'dem', 'der', 'bitte', 'doch', 'kurz', 'auf', 'sehen', 'mich', 'ihn', 'da', 'dort', 'hier', 'jetzt', 'bildschirm', 'terminal', 'screen', 'gerade', 'noch', 'einmal', 'schnell', 'was', 'wie', 'aussieht', 'los', 'ist', 'macht', 'passiert', 'gibt', 'abgeht', 'läuft', 'tut', 'im', 'in', 'bei', 'beim', 'vom', 'von', 'an', 'drauf', 'rein', 'hin']);

export type ShowIntent<T> = { kind: 'overview' } | { kind: 'close' } | { kind: 'terminal'; target: T | 'focus' };

/**
 * "Zeig mir Truscon", "Mach mal die Übersicht auf", "Lass mal sehen, was der Scraper macht":
 * read here, not by the model — she said "ich zeig's dir" and nothing opened (field 05.12.).
 * A terminal name only through `resolve` (strict); without a name, only when the rest of the
 * sentence just points ("zeig mal", "mach das auf") — "Zeig mir ein Wort" stays the model's.
 */
export function showIntent<T>(utterance: string, resolve: (name: string) => T | null): ShowIntent<T> | null {
  const u = utterance.trim();
  if (SH_CLOSE.test(u)) return { kind: 'close' };
  let verb: string;
  let tail: string;
  // "Kannst du mir Truscon zeigen?" — the verb comes last.
  const ask = SH_ASK.exec(u);
  if (ask && SH_INF.test(ask[1])) {
    verb = 'zeig';
    tail = ask[1].replace(SH_INF, ' ');
  } else {
    const rest = u.replace(SH_LEAD, '');
    const m = SH_VERB.exec(rest);
    if (!m) return null;
    verb = m[0].toLowerCase();
    tail = rest.slice(m[0].length);
  }
  const toks = tail.toLowerCase().replace(/[!?.,:]/g, ' ').split(/\s+/).filter(Boolean);
  // "mach" and "lass" show only with "auf" / "sehen": "Mach weiter" is a forward, not a panel.
  if (/^mach/.test(verb) && !toks.includes('auf')) return null;
  if (/^(lass|kann ich|will ich|darf ich)/.test(verb) && !toks.some((w) => /^sehen|^anschauen|^angucken/.test(w))) return null;
  // Name candidates: up to 4 words, never across a comma.
  const parts = tail.split(',').map((p) => p.replace(/[!?.:]/g, ' ').split(/\s+/).filter(Boolean));
  for (const words of parts) {
    for (let len = Math.min(4, words.length); len >= 1; len--) {
      for (let i = 0; i + len <= words.length; i++) {
        const cand = words.slice(i, i + len);
        if (cand.every((w) => SH_POINT.has(w.toLowerCase()))) continue;
        const hit = resolve(cand.join(' '));
        if (hit) return { kind: 'terminal', target: hit };
      }
    }
  }
  if (toks.some((w) => SH_OVERVIEW.has(w))) return { kind: 'overview' };
  if (toks.every((w) => SH_POINT.has(w))) return { kind: 'terminal', target: 'focus' };
  return null;
}

const SHOW_CLAIM_RE = /\b(?:ich\s+zeig(?:e|'s|s)?\b|zeig(?:e)?\s+ich\b|ich\s+(?:mach|öffne)(?:\s+(?:dir|es|das|den|ihn|die))*\s+(?:auf|mal)\b|ich\s+öffne\b|hier\s+siehst\s+du\b|schau\s+(?:mal\s+)?(?:hier|rein)\b|hab(?:e)?\s+(?:dir\s+)?(?:\S+\s+){0,3}(?:geöffnet|aufgemacht)\b)/i;
/** "Ich zeig's dir", "Schau mal hier": she says she shows something (the server then really does). */
export function claimsShow(sentence: string): boolean { return SHOW_CLAIM_RE.test(sentence); }

/** What his words over her voice mean (06.12.: two words of any kind stopped her dead). */
export type Overlap = 'ack' | 'laugh' | 'stop' | 'talk' | 'unsure';
const ACK = new Set(['mhm', 'hm', 'hmm', 'mhmm', 'ja', 'jaja', 'jap', 'jo', 'genau', 'okay', 'ok', 'stimmt', 'richtig', 'ah', 'aha', 'achso', 'klar', 'sicher', 'cool', 'nice', 'krass', 'echt', 'wow', 'oh']);
const STOP = new Set(['warte', 'wart', 'stopp', 'stop', 'moment', 'halt', 'nein', 'sekunde', 'momentchen']);
const LAUGH_RE = /^(ha|hi|he)+$/;
export function overlapKind(text: string): Overlap {
  const words = text.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  if (!words.length) return 'unsure';
  if (words.every((w) => LAUGH_RE.test(w))) return 'laugh';
  if (STOP.has(words[0])) return 'stop';
  if (words.every((w) => ACK.has(w))) return 'ack';
  return words.length >= 3 ? 'talk' : 'unsure';
}
