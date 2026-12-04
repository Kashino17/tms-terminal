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
