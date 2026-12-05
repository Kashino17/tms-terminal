/**
 * Rem Live sits on the Mac and only sees the Mac's terminals. The app is
 * connected to every device, so it keeps a short book of what the other
 * devices report (titles, AI tool, task, open question) and hands it to Rem
 * as rem:peers. Pure: the same file runs in React Native and in the tests.
 */
const OPTION_RE = /^\s*(?:[❯›>]\s*)?(\d+)[.)]\s+(.+?)\s*$/;

/** The question and the numbered answers out of a prompt snippet. */
export function readPrompt(snippet) {
  const lines = String(snippet || '').split('\n').map((l) => l.replace(/[│╭╮╰╯─]+/g, ' ').trim()).filter(Boolean);
  const options = [];
  const text = [];
  for (const l of lines) {
    const m = OPTION_RE.exec(l);
    if (m) options.push(m[2]);
    else text.push(l);
  }
  const question = [...text].reverse().find((l) => l.endsWith('?')) || text[text.length - 1] || '';
  return { question: question.slice(0, 200), options: options.slice(0, 9) };
}

export function createPeerBook() {
  /** srvId → { titles, clis, acts } */
  const devs = new Map();
  /** sessionId → prompt (session ids are unique across devices) */
  const prompts = new Map();
  const dev = (id) => {
    if (!devs.has(id)) devs.set(id, { titles: {}, clis: {}, acts: {} });
    return devs.get(id);
  };
  const merge = (into, map, full) => {
    if (full) for (const k of Object.keys(into)) if (!(k in map)) delete into[k];
    for (const [k, v] of Object.entries(map || {})) { if (v == null) delete into[k]; else into[k] = v; }
  };

  return {
    /** Every message of device `srvId` passes here; the ones that matter are kept. */
    note(srvId, m) {
      if (!m || typeof m.type !== 'string') return;
      const d = dev(srvId);
      switch (m.type) {
        case 'terminal:titles': merge(d.titles, m.payload?.titles, true); break;
        case 'terminal:title': if (m.sessionId) merge(d.titles, { [m.sessionId]: m.payload?.title ?? null }); break;
        case 'terminal:cli': merge(d.clis, m.payload?.clis, m.payload?.full); break;
        case 'terminal:activity': {
          const acts = m.payload?.activities || {};
          merge(d.acts, acts, m.payload?.full);
          // Working again: whatever was asked has been answered.
          for (const [sid, a] of Object.entries(acts)) if (a && a.state === 'working') prompts.delete(sid);
          break;
        }
        case 'terminal:prompt_detected':
          if (m.sessionId) prompts.set(m.sessionId, { kind: m.payload?.kind || 'permission', ...readPrompt(m.payload?.snippet) });
          break;
        case 'terminal:closed': if (m.sessionId) this.forget(m.sessionId); break;
        default: break;
      }
    },
    /** Is a question open there right now? Rem's keys go to a peer only then. */
    hasPrompt(sessionId) { return prompts.has(sessionId); },
    /** The question is answered (we sent keys) or the terminal is gone. */
    forget(sessionId) { prompts.delete(sessionId); },
    /** The terminals of one device in Rem's shape (RemTerminal on the server). */
    list(srvId, device, sessionIds) {
      const d = dev(srvId);
      return sessionIds.map((id) => {
        const a = d.acts[id];
        const p = prompts.get(id);
        const t = {
          id,
          name: d.titles[id] || 'Terminal',
          device,
          cli: d.clis[id] || null,
          state: p ? (p.kind === 'question' ? 'asking' : 'waiting') : (a && a.state) || 'idle',
          line: (a && a.task) || '',
        };
        if (p) t.prompt = p;
        return t;
      });
    },
  };
}
