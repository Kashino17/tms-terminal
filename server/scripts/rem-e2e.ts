// End-to-end check of Rem Live against the real LM Studio and the real voice —
// but NOT the live TMS server: only Rem's part of the WebSocket (hub.ts) on a
// test port, no terminals of this process (the board is fed as a "peer").
//
//   cd server && TMS_REM_HISTORY=/tmp/rem-e2e.json \
//     node --require ts-node/register scripts/rem-e2e.ts [port] [transcript.json]
//
// Passes when Rem's first spoken piece (with sound) arrives < 4 s after the
// question, no piece contains a URL, and the turn ends with a final piece.
import http from 'http';
import fs from 'fs';
import WebSocket, { WebSocketServer } from 'ws';
import { createRemConnection } from '../src/rem/hub';
import { shutdownVoice } from '../src/voice/engine';

const port = Number(process.argv[2] ?? 8798);
const transcriptFile = process.argv[3];
if (!process.env.TMS_REM_HISTORY) { console.error('TMS_REM_HISTORY setzen — sonst landet der Test in Rems echtem Gedächtnis.'); process.exit(2); }

const server = http.createServer((_q, r) => { r.writeHead(200); r.end('rem e2e\n'); });
const wss = new WebSocketServer({ server });
wss.on('connection', (ws) => {
  const rem = createRemConnection((m) => ws.send(JSON.stringify(m)));
  ws.on('message', (raw) => { try { rem.handle(JSON.parse(String(raw))); } catch { /* ignore */ } });
  ws.on('close', () => rem.dispose());
});

const PEERS = [
  { id: 'w1', name: 'Pinterest Scraper', device: 'Windows-PC', cli: 'claude', state: 'done', line: 'Parser repariert, 27 Tests grün' },
  { id: 'w2', name: 'TMS Server', device: 'Windows-PC', cli: 'claude', state: 'waiting', line: 'npm install sharp', prompt: { kind: 'permission', question: 'Do you want to run npm install sharp@0.34.2?', options: ['Yes', 'No'] } },
  { id: 'w3', name: 'Game Build', device: 'Windows-PC', cli: 'gemini', state: 'working', line: 'baut Shader' },
];

server.listen(port, '127.0.0.1', () => {
  const c = new WebSocket(`ws://127.0.0.1:${port}`);
  const log: Array<{ at: number; type: string; payload: any }> = [];
  let asked = 0;
  let firstAudio = -1;
  const fail = (why: string) => { console.error('✖', why); finish(1); };
  const finish = (code: number) => {
    if (transcriptFile) fs.writeFileSync(transcriptFile, JSON.stringify(log));
    shutdownVoice(); c.close(); server.close(); process.exit(code);
  };
  const timer = setTimeout(() => fail('kein Ende nach 60 s'), 60_000);
  c.on('open', () => {
    c.send(JSON.stringify({ type: 'rem:open', payload: { greet: false } }));
    c.send(JSON.stringify({ type: 'rem:peers', payload: { device: 'Windows-PC', terminals: PEERS } }));
    // Opening the room loads the voice (prewarm, ~2 s); in the app Rem greets meanwhile.
    setTimeout(() => {
      asked = Date.now();
      c.send(JSON.stringify({ type: 'rem:type', payload: { text: 'Was machen meine Terminals?' } }));
    }, 3000);
  });
  c.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    const at = asked ? Date.now() - asked : 0;
    // The sound is large and not needed for the replay of the room.
    log.push({ at, type: m.type, payload: m.type === 'rem:speech' ? { ...m.payload, audio: m.payload.audio ? `<${m.payload.audio.length}>` : '' } : m.payload });
    if (m.type === 'rem:speech') {
      const p = m.payload;
      console.log(`${String(at).padStart(5)} ms  #${p.seq} [${p.lang}] ${p.text}${p.last ? ' (Ende)' : ''}`);
      c.send(JSON.stringify({ type: 'rem:played', payload: { seq: p.seq } }));
      // Before the question Rem may announce a waiting terminal on her own — not the turn under test.
      if (!asked) return;
      if (/https?:\/\/|www\.|\.(com|de|io|dev)\b/i.test(p.text)) return fail(`URL gesprochen: ${p.text}`);
      if (p.audio && firstAudio < 0) firstAudio = at;
      if (p.last) {
        clearTimeout(timer);
        if (firstAudio < 0) return fail('kein Ton');
        if (firstAudio >= 4000) return fail(`erster Ton nach ${firstAudio} ms (≥ 4 s)`);
        console.log(`✔ erster Ton nach ${firstAudio} ms`);
        finish(0);
      }
    } else if (m.type === 'rem:text') {
      console.log(`${String(at).padStart(5)} ms  Text: ${m.payload.text}`);
      if (/LM Studio/.test(m.payload.text)) fail('LM Studio aus');
    } else if (m.type !== 'rem:terminals') console.log(`${String(at).padStart(5)} ms  ${m.type} ${JSON.stringify(m.payload).slice(0, 120)}`);
  });
});
