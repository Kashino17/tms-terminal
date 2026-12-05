/**
 * Rem's head: LM Studio's OpenAI-compatible API on this Mac, streamed.
 * Thinking is switched off (reasoning_effort "none") — Rem has to answer
 * within a breath, and Qwen4 thinks by default.
 */
export const LMSTUDIO = 'http://127.0.0.1:1234/v1';

export interface ToolCall { id: string; name: string; args: string }
export interface ChatMsg {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}
export interface ToolSpec {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}
export type LlmEvent = { type: 'text'; delta: string } | { type: 'tools'; calls: ToolCall[] };

/** LM Studio is not running (or not reachable). */
export class LlmOffline extends Error {}

const PREFERRED = ['qwen4-35b-a3b', 'qwen3.6-35b-a3b'];

/** The model Rem talks with: Qwen4 35B A3B if it is there. */
export async function pickModel(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  try {
    const res = await fetchImpl(`${LMSTUDIO}/models`);
    const ids = ((await res.json()) as { data?: Array<{ id: string }> }).data?.map((m) => m.id) ?? [];
    for (const want of PREFERRED) { const hit = ids.find((id) => id.toLowerCase().includes(want)); if (hit) return hit; }
    return ids.find((id) => !/embed/i.test(id)) ?? null;
  } catch {
    return null;
  }
}

/** The wire format sends tool calls as {id, type, function:{name, arguments}}. */
function wireMessages(messages: ChatMsg[]): unknown[] {
  return messages.map((m) => m.tool_calls?.length
    ? { role: m.role, content: m.content, tool_calls: m.tool_calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })) }
    : m.tool_call_id ? { role: m.role, content: m.content, tool_call_id: m.tool_call_id } : { role: m.role, content: m.content });
}

const OTHER_SYS = `Kadir redet per Sprache mit Rem. Rem ist seine Assistentin UND seine Vertraute/Freundin aus Sankt Petersburg: Sie kümmert sich um seine Terminals (Programme, an denen KIs für ihn arbeiten), und die beiden reden auch privat – Alltag, Gefühle, Flirten, Intimes und Sexuelles, Rollenspiel, Russisch üben. Sein Handy-Mikrofon hört alles im Raum mit.
Frage: Redet Kadir mit dem letzten Satz eindeutig mit jemand ANDEREM als Rem – mit Menschen bei ihm im Raum, am Telefon, oder ist es ein fremdes Gespräch / Fernsehen?
Alles, was zu seinem Gespräch mit Rem passen kann, zählt NICHT als jemand anderes: Fragen, Bitten, Kommentare, Arbeit, Terminals, ihr Leben, Zärtliches, Versautes, Stöhnen, kurze Reaktionen wie „okay“ oder „oh yeah“. Nur „ja“, wenn er hörbar jemand anderen anspricht (Name/Anrede einer anderen Person, „Mama“, „Schatz, kannst du …“ an jemanden im Raum) oder es klar ein fremdes Gespräch ist.
Antworte nur mit "ja" (eindeutig jemand anderes) oder "nein".`;

/**
 * Was the heard sentence clearly meant for someone else (people in his room, a call, TV)?
 * A separate one-word question: in her role the model answered everything (field 05.12.:
 * "Ja Mama, ich komm gleich" got an answer even with the rule and examples in her prompt);
 * asked on its own it judged 18 of 18 test sentences right, in ~160 ms. Unsure or slow → false.
 */
export async function spokeToSomeoneElse(model: string, context: string, heard: string, timeoutMs = 1500, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${LMSTUDIO}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, temperature: 0, reasoning_effort: 'none', max_tokens: 3,
        messages: [{ role: 'system', content: OTHER_SYS }, { role: 'user', content: `${context ? `Bisher:\n${context}\n\n` : ''}Gehört: „${heard}“` }],
      }),
      signal: ctl.signal,
    });
    const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return /^\W*ja\b/i.test(j.choices?.[0]?.message?.content ?? '');
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export type Backchannel = 'none' | 'mhm' | 'ah' | 'laugh' | 'wow' | 'oh_no' | 'aww';
const BACKCHANNELS: Backchannel[] = ['mhm', 'ah', 'laugh', 'wow', 'oh_no', 'aww'];
const BACKCHANNEL_SYS = `Kadir erzählt Rem gerade etwas und macht eine kurze Pause mitten im Erzählen. Rem ist seine Freundin/Vertraute. Welcher kurze Laut von Rem passt jetzt als Zuhören, ohne ihn zu unterbrechen?
mhm = neutral zuhören, ah = sie versteht/erkennt etwas, laugh = es ist witzig, wow = erstaunlich/beeindruckend, oh_no = schlimm/ärgerlich/Pech, aww = süß/rührend/traurig, none = lieber still (er gibt eine Anweisung, eine Frage an sie, oder ein Laut würde stören).
Antworte nur mit einem Wort: mhm, ah, laugh, wow, oh_no, aww oder none.`;

/** Her listening sound for a pause in his telling (a parallel slot of LM Studio; too slow → none). */
export async function backchannelKind(model: string, context: string, partial: string, timeoutMs = 700, fetchImpl: typeof fetch = fetch): Promise<Backchannel> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${LMSTUDIO}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, temperature: 0, reasoning_effort: 'none', max_tokens: 4,
        messages: [{ role: 'system', content: BACKCHANNEL_SYS }, { role: 'user', content: `${context ? `Bisher:\n${context}\n\n` : ''}Er erzählt gerade: „${partial}“` }],
      }),
      signal: ctl.signal,
    });
    const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const w = (j.choices?.[0]?.message?.content ?? '').trim().toLowerCase().replace(/[^a-z_]/g, '');
    return (BACKCHANNELS as string[]).includes(w) ? (w as Backchannel) : 'none';
  } catch {
    return 'none';
  } finally {
    clearTimeout(timer);
  }
}

const BRIEF_SYS = `Du fasst für eine Assistentin zusammen, was in einem Terminal zuletzt passiert ist (dort arbeitet meist eine KI wie Claude für den Nutzer).
Schreib höchstens 2 kurze Sätze auf Deutsch: was zuletzt erledigt oder herausgefunden wurde (mit den wichtigen Zahlen und Namen), und was gerade läuft oder worauf es wartet (Freigabe, Frage, Test).
Keine Pfade, keine Befehle, kein Markdown, keine Einleitung.`;

/** "Lagebild" for one terminal: its log and screen in ≤ 2 sentences (a parallel slot of LM Studio). */
export async function summarizeTerminal(model: string, name: string, text: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(`${LMSTUDIO}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model, temperature: 0.2, reasoning_effort: 'none', max_tokens: 110,
      messages: [{ role: 'system', content: BRIEF_SYS }, { role: 'user', content: `Terminal „${name}“:\n\n${text}` }],
    }),
    signal,
  });
  if (!res.ok) throw new Error(`LM Studio ${res.status}`);
  const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return j.choices?.[0]?.message?.content ?? '';
}

export async function* streamChat(
  req: { model: string; messages: ChatMsg[]; tools: ToolSpec[]; signal: AbortSignal },
  fetchImpl: typeof fetch = fetch,
): AsyncGenerator<LlmEvent> {
  let res: Response;
  try {
    res = await fetchImpl(`${LMSTUDIO}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: req.model, stream: true, temperature: 0.7, reasoning_effort: 'none',
        messages: wireMessages(req.messages), ...(req.tools.length ? { tools: req.tools } : {}),
      }),
      signal: req.signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') return;
    throw new LlmOffline((e as Error).message);
  }
  if (!res.ok || !res.body) throw new LlmOffline(`LM Studio answered ${res.status}`);

  const calls: Array<{ id: string; name: string; args: string }> = [];
  const decoder = new TextDecoder();
  let buf = '';
  let inThink = false;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data: {')) continue;
        let delta: { content?: string; tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }> };
        try { delta = JSON.parse(line.slice(6)).choices?.[0]?.delta ?? {}; } catch { continue; }
        for (const tc of delta.tool_calls ?? []) {
          const c = (calls[tc.index] ??= { id: '', name: '', args: '' });
          if (tc.id) c.id = tc.id;
          if (tc.function?.name) c.name += tc.function.name;
          if (tc.function?.arguments) c.args += tc.function.arguments;
        }
        if (delta.content) {
          // Leftover <think> blocks some templates emit even with thinking off.
          let text = '';
          let rest = delta.content;
          while (rest) {
            if (inThink) { const e = rest.indexOf('</think>'); if (e < 0) { rest = ''; break; } inThink = false; rest = rest.slice(e + 8); }
            else { const s = rest.indexOf('<think>'); if (s < 0) { text += rest; rest = ''; } else { text += rest.slice(0, s); inThink = true; rest = rest.slice(s + 7); } }
          }
          if (text) yield { type: 'text', delta: text };
        }
      }
    }
  } catch (e) {
    if ((e as Error).name === 'AbortError') return;
    throw e;
  }
  const done = calls.filter(Boolean).map((c, i) => ({ id: c.id || `call${i}`, name: c.name, args: c.args || '{}' }));
  if (done.length) yield { type: 'tools', calls: done };
}
