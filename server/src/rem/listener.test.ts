import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RemListener, type ListenerDeps } from './listener';
import type { PcmStream } from '../audio/adts-pcm';

/**
 * Fakes: one uploaded byte = one 32 ms frame (512 samples) whose amplitude is byte/100.
 * The fake VAD rates a frame by its amplitude; the fake Whisper writes one "wort"
 * per loud frame — so texts show exactly which audio was transcribed.
 */
const FRAME = 512;
function fakePcm(): PcmStream {
  let bytes: number[] = [];
  return {
    push(b: Buffer) { bytes.push(...b); },
    async samples() { const s = new Float32Array(bytes.length * FRAME); bytes.forEach((v, i) => s.fill(v / 100, i * FRAME, (i + 1) * FRAME)); return s; },
    get bytes() { return bytes.length; },
    release() { bytes = []; },
  };
}
const fakeVad = { probs: async (_s: string, pcm: Float32Array) => { const out: number[] = []; for (let i = 0; i + FRAME <= pcm.length; i += FRAME) out.push(pcm[i]); return out; }, reset: () => {} };
// Remainders are not kept by the fake: the listener always hands whole frames.

function setup(over: Partial<ListenerDeps> = {}) {
  const sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const heard: string[] = [];
  const logs: string[] = [];
  let clock = 0;
  const deps: ListenerDeps = {
    openPcm: fakePcm,
    vad: fakeVad,
    transcribe: async (s) => {
      // Counted per sample, not by stepping 512: the 300 ms lead-in is not frame-aligned.
      let loudSamples = 0, junk = false;
      for (let i = 0; i < s.length; i++) { if (s[i] >= 0.5) loudSamples++; if (Math.abs(s[i] - 0.77) < 1e-6) junk = true; }
      const loud = Math.round(loudSamples / FRAME);
      if (junk) return 'Untertitel der Amara.org-Community';
      return loud ? `${Array(loud).fill('wort').join(' ')}.` : '';
    },
    fix: (t) => t,
    send: (m) => sent.push(m),
    heard: (t) => heard.push(t),
    log: (m) => logs.push(m),
    now: () => clock,
    ...over,
  };
  const l = new RemListener(deps);
  let offset = 0;
  /** Streams frames like the phone: chunks of 5 frames (160 ms), the clock moves with them. */
  async function stream(id: string, frames: number[]) {
    for (let i = 0; i < frames.length; i += 5) {
      const data = Buffer.from(frames.slice(i, i + 5));
      l.handle({ type: 'dictation:chunk', payload: { id, offset, data: data.toString('base64') } });
      offset += data.length; clock += data.length * 32;
      await l.idle();
    }
  }
  return { l, sent, heard, logs, stream, total: () => offset, deps };
}
/** Her sentence in the fakes' words (an echo of it is a run of "wort"). */
const HER = Array(60).fill('wort').join(' ') + '.';
const frames = (...plan: Array<[number, number]>) => plan.flatMap(([v, n]) => Array(n).fill(v));
const of = (sent: Array<{ type: string; payload: Record<string, unknown> }>, type: string) => sent.filter((m) => m.type === type).map((m) => m.payload);

test('Freisprechen: Teiltexte vor dem Satzende, dann genau ein final und heard()', async () => {
  const { l, sent, heard, stream } = setup();
  l.handle({ type: 'dictation:start', payload: { id: 'rem-a', format: 'adts', mode: 'free' } });
  await stream('rem-a', frames([5, 10], [90, 40], [5, 30]));
  const partials = of(sent, 'rem:partial');
  const finals = partials.filter((p) => p.final);
  assert.equal(finals.length, 1);
  assert.ok(partials.findIndex((p) => !p.final && String(p.text).length) < partials.indexOf(finals[0]), 'Teiltext vor dem Ende');
  assert.equal(heard.length, 1);
  assert.equal(heard[0].split(' ').length, 40, 'der ganze Satz, inkl. Vorlauf');
  assert.equal(of(sent, 'rem:speech_started').length, 1);
  assert.equal(of(sent, 'rem:speech_stopped').length, 1);
});

test('Freisprechen: zwei Sätze mit Pause → zwei Äußerungen', async () => {
  const { l, heard, stream } = setup();
  l.handle({ type: 'dictation:start', payload: { id: 'rem-b', format: 'adts', mode: 'free' } });
  await stream('rem-b', frames([5, 10], [90, 20], [5, 30], [90, 15], [5, 30]));
  assert.deepEqual(heard.map((h) => h.split(' ').length), [20, 15]);
});

test('Halten: Pausen beenden nichts, dictation:end liefert sofort ein final + dictation:result', async () => {
  const { l, sent, heard, stream, total } = setup();
  l.handle({ type: 'dictation:start', payload: { id: 'rem-c', format: 'adts', mode: 'ptt' } });
  await stream('rem-c', frames([90, 20], [5, 40], [90, 10]));
  assert.equal(heard.length, 0, 'Denkpause beim Halten beendet nichts');
  l.handle({ type: 'dictation:end', payload: { id: 'rem-c', totalBytes: total() } });
  await l.idle();
  assert.equal(heard.length, 1);
  assert.equal(heard[0].split(' ').length, 30);
  const res = of(sent, 'dictation:result');
  assert.equal(res.length, 1);
  assert.equal(res[0].text, heard[0]);
});

test('ohne mode (App ≤ 1.163.2) gilt Halten: das Ende kommt vom Handy', async () => {
  const { l, heard, stream, total } = setup();
  l.handle({ type: 'dictation:start', payload: { id: 'rem-d', format: 'adts' } });
  await stream('rem-d', frames([90, 20], [5, 40]));
  assert.equal(heard.length, 0);
  l.handle({ type: 'dictation:end', payload: { id: 'rem-d', totalBytes: total() } });
  await l.idle();
  assert.equal(heard.length, 1);
});

test('short ptt is dropped silently', async () => {
  const { l, sent, heard, stream, total } = setup();
  l.handle({ type: 'dictation:start', payload: { id: 'rem-e', format: 'adts', mode: 'ptt' } });
  await stream('rem-e', frames([90, 4], [5, 5]));
  l.handle({ type: 'dictation:end', payload: { id: 'rem-e', totalBytes: total() } });
  await l.idle();
  assert.deepEqual(heard, []);
  assert.equal(of(sent, 'dictation:result')[0]?.text, '', 'App bekommt ein leeres Ergebnis und hört weiter zu');
});

test('Halluzination „Untertitel der Amara.org-Community“ wird verworfen', async () => {
  const { l, heard, stream, total, logs } = setup();
  l.handle({ type: 'dictation:start', payload: { id: 'rem-f', format: 'adts', mode: 'ptt' } });
  await stream('rem-f', frames([77, 30]));
  l.handle({ type: 'dictation:end', payload: { id: 'rem-f', totalBytes: total() } });
  await l.idle();
  assert.deepEqual(heard, []);
  assert.ok(logs.some((m) => /dropped/.test(m)));
});

test('resume after reconnect delivers one final', async () => {
  const { l, sent, heard, stream, total } = setup();
  l.handle({ type: 'dictation:start', payload: { id: 'rem-g', format: 'adts', mode: 'ptt' } });
  await stream('rem-g', frames([90, 20]));
  l.handle({ type: 'dictation:end', payload: { id: 'rem-g', totalBytes: total() } });
  l.handle({ type: 'dictation:end', payload: { id: 'rem-g', totalBytes: total() } });
  await l.idle();
  l.handle({ type: 'dictation:resume', payload: { id: 'rem-g' } });
  await l.idle();
  assert.equal(heard.length, 1);
  const st = of(sent, 'dictation:state').at(-1)!;
  assert.equal(st.status, 'done');
  assert.equal(st.text, heard[0]);
});

test('vad failure falls back to energy', async () => {
  const { l, heard, stream, logs } = setup({ vad: { probs: async () => { throw new Error('vad down'); }, reset: () => {} } });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-h', format: 'adts', mode: 'free' } });
  await stream('rem-h', frames([3, 40], [90, 30], [3, 30]));
  assert.equal(heard.length, 1);
  assert.equal(heard[0].split(' ').length, 30);
  assert.equal(logs.filter((m) => /loudness/.test(m)).length, 1, 'einmal geloggt');
});

test('ack nach jedem chunk, Lücke → state receiving', async () => {
  const { l, sent } = setup();
  l.handle({ type: 'dictation:start', payload: { id: 'rem-i', format: 'adts', mode: 'free' } });
  l.handle({ type: 'dictation:chunk', payload: { id: 'rem-i', offset: 0, data: Buffer.from([5, 5]).toString('base64') } });
  l.handle({ type: 'dictation:chunk', payload: { id: 'rem-i', offset: 9, data: Buffer.from([5]).toString('base64') } });
  await l.idle();
  assert.deepEqual(of(sent, 'dictation:ack').map((p) => p.bytes), [0, 2, 2]);
  assert.deepEqual(of(sent, 'dictation:state').map((p) => [p.status, p.bytes]), [['receiving', 2]]);
});

test('nur rem-Kennungen gehören dem Zuhörer', () => {
  const { l } = setup();
  assert.equal(l.handle({ type: 'dictation:start', payload: { id: 'd-123', format: 'adts' } }), false);
  assert.equal(l.handle({ type: 'dictation:start', payload: { id: 'rem-x', format: 'adts' } }), true);
  assert.equal(l.handle({ type: 'rem:ptt_end', payload: { id: 'rem-x' } }), true);
  assert.equal(l.handle({ type: 'rem:open', payload: {} }), false);
});

test('lange Stille geht nie an Whisper (dort erfindet es „Vielen Dank.“) — gekürzt auf kurze Lücken', async () => {
  let longestSilence = 0;
  const { l, stream, total, heard } = setup({
    transcribe: async (s) => {
      let run = 0, loud = 0;
      for (let i = 0; i + FRAME <= s.length; i += FRAME) {
        if (s[i] < 0.35) { run++; longestSilence = Math.max(longestSilence, run); } else { run = 0; loud++; }
      }
      return loud ? `${Array(loud).fill('wort').join(' ')}.` : '';
    },
  });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-s', format: 'adts', mode: 'ptt' } });
  await stream('rem-s', frames([5, 20], [90, 20], [5, 180], [90, 15], [5, 10]));
  l.handle({ type: 'dictation:end', payload: { id: 'rem-s', totalBytes: total() } });
  await l.idle();
  assert.equal(heard[0].split(' ').length, 35, 'beide Teile gehört');
  assert.ok(longestSilence <= 10, `längste Stille an Whisper: ${longestSilence} Rahmen`);
});

test('ein Stück ganz ohne Sprache geht nie an Whisper (Rauschspitzen in einer Denkpause)', async () => {
  const empty: number[] = [];
  const { l, stream, total, heard } = setup({
    transcribe: async (s) => {
      let loud = 0;
      for (let i = 0; i + FRAME <= s.length; i += FRAME) if (s[i] >= 0.5) loud++;
      if (!loud) empty.push(s.length);
      return loud ? `${Array(loud).fill('wort').join(' ')}.` : 'Vielen Dank.';
    },
  });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-p', format: 'adts', mode: 'ptt' } });
  await stream('rem-p', frames([90, 20], [5, 20], [40, 1], [5, 20], [40, 1], [5, 20], [40, 1], [5, 20], [90, 15]));
  l.handle({ type: 'dictation:end', payload: { id: 'rem-p', totalBytes: total() } });
  await l.idle();
  assert.deepEqual(empty, [], 'kein Whisper-Lauf ohne Sprache');
  assert.ok(!/Vielen Dank/.test(heard[0]), heard[0]);
});

test('Loslassen → nur noch EIN Whisper-Lauf (kein Teiltext mehr davor)', async () => {
  let calls = 0;
  const { l, stream, total, deps } = setup();
  const base = deps.transcribe;
  deps.transcribe = async (s) => { calls++; return base(s); };
  l.handle({ type: 'dictation:start', payload: { id: 'rem-q', format: 'adts', mode: 'ptt' } });
  await stream('rem-q', frames([90, 40]));
  await new Promise((r) => setTimeout(r, 5));
  const before = calls;
  // a partial would be due now (the fake clock moved on): the release must not run it
  (deps as { now: () => number }).now = () => 1e9;
  l.handle({ type: 'dictation:end', payload: { id: 'rem-q', totalBytes: total() } });
  await l.idle();
  assert.equal(calls - before, 1);
});

test('nach dem letzten Teiltext nichts mehr gesagt → er ist das Endergebnis, ohne weiteren Whisper-Lauf', async () => {
  let calls = 0;
  const { l, stream, total, deps, heard } = setup();
  const base = deps.transcribe;
  deps.transcribe = async (s) => { calls++; return base(s); };
  l.handle({ type: 'dictation:start', payload: { id: 'rem-r', format: 'adts', mode: 'ptt' } });
  await stream('rem-r', frames([90, 30], [5, 30]));   // speaks, then holds on in silence: live texts keep coming
  const before = calls;
  l.handle({ type: 'dictation:end', payload: { id: 'rem-r', totalBytes: total() } });
  await l.idle();
  assert.equal(calls - before, 0, 'der letzte Teiltext deckt alles ab');
  assert.equal(heard[0].split(' ').length, 30);
});

function gateFake(armed: boolean) {
  const calls: string[] = [];
  return { calls, armed, feed: () => null, echo: () => { calls.push('echo'); }, skip: () => { calls.push('skip'); } };
}
const armedGate = () => gateFake(true);

test('Ins-Wort-fallen nur bei echter Sprache, nicht bei Rems Echo', async () => {
  let said: string | null = HER;
  let interrupts = 0;
  const { l, heard, logs, stream } = setup({ speaking: () => said, interrupt: () => { interrupts++; }, gate: armedGate() });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-e', format: 'adts', mode: 'free' } });
  // Her own sentence through the speaker: the words are hers → echo, dropped.
  await stream('rem-e', frames([5, 10], [90, 30], [5, 30]));
  assert.equal(interrupts, 0);
  assert.deepEqual(heard, []);
  assert.ok(logs.some((m) => /echo/.test(m)), logs.join('\n'));
  // He talks over a different sentence of hers: she is interrupted, his words count.
  said = 'Game Build ist fertig. Soll ich die Tests starten?';
  await stream('rem-e', frames([90, 30], [5, 30]));
  assert.equal(interrupts, 1);
  assert.equal(heard.length, 1);
});

test('Echo-Tor nicht scharf: was während ihrer Stimme kommt, zählt nicht — danach normal', async () => {
  let said: string | null = 'Game Build ist fertig.';
  let interrupts = 0;
  const gate = gateFake(false);
  const { l, sent, heard, stream } = setup({ speaking: () => said, interrupt: () => { interrupts++; }, gate });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-g', format: 'adts', mode: 'free' } });
  await stream('rem-g', frames([5, 10], [90, 30], [5, 30]));
  assert.equal(interrupts, 0);
  assert.deepEqual(heard, []);
  assert.equal(of(sent, 'rem:speech_started').length, 0, 'nicht einmal angezeigt');
  assert.deepEqual(gate.calls, ['skip'], 'seine Worte (kein Echo): die Antwort zählt nicht fürs Tor, entschärft aber nicht');
  said = null;
  await stream('rem-g', frames([90, 30], [5, 30]));
  assert.equal(heard.length, 1);
});

test('Echo-Tor nicht scharf: ihr Echo wird erkannt und entschärft', async () => {
  const gate = gateFake(false);
  const { l, heard, stream } = setup({ speaking: () => HER, interrupt: () => {}, gate });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-h', format: 'adts', mode: 'free' } });
  await stream('rem-h', frames([5, 10], [90, 30], [5, 30]));
  assert.deepEqual(heard, []);
  assert.ok(gate.calls.length >= 1 && gate.calls.every((c) => c === 'echo'), gate.calls.join());
});

test('Ins-Wort-fallen meldet dem Tor: keine Messung, kein Echo (Review #1)', async () => {
  const gate = armedGate();
  const { l, stream } = setup({ speaking: () => 'Game Build ist fertig.', interrupt: () => {}, gate });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-i', format: 'adts', mode: 'free' } });
  await stream('rem-i', frames([5, 10], [90, 30], [5, 30]));
  assert.deepEqual(gate.calls, ['skip']);
});

test('Nachhall nach ihrem Stück wird nicht zu seiner Äußerung (Review #2)', async () => {
  let interrupts = 0;
  const { l, heard, stream } = setup({ speaking: () => null, recent: () => HER, interrupt: () => { interrupts++; }, gate: gateFake(false) });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-t', format: 'adts', mode: 'free' } });
  await stream('rem-t', frames([5, 10], [90, 30], [5, 30]));
  assert.deepEqual(heard, []);
  assert.equal(interrupts, 0);
});

test('Nach ihrem Stück: seine eigenen Worte zählen normal', async () => {
  const { l, heard, stream } = setup({ speaking: () => null, recent: () => 'Game Build ist fertig.', interrupt: () => {}, gate: gateFake(false) });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-u', format: 'adts', mode: 'free' } });
  await stream('rem-u', frames([5, 10], [90, 30], [5, 30]));
  assert.equal(heard.length, 1);
});

test('Freisprechen: was beim Ende der Aufnahme noch offen ist, wird nicht nachgereicht (Review #4)', async () => {
  const { l, heard, stream, total } = setup();
  l.handle({ type: 'dictation:start', payload: { id: 'rem-f', format: 'adts', mode: 'free' } });
  await stream('rem-f', frames([5, 10], [90, 20], [5, 30], [90, 15]));   // a sentence, then a new one starts
  assert.equal(heard.length, 1);
  l.handle({ type: 'dictation:end', payload: { id: 'rem-f', totalBytes: total() } });
  await l.idle();
  assert.equal(heard.length, 1, 'das Bruchstück ersetzt nicht die Antwort auf den ganzen Satz');
});

test('Abbruch mitten im Durchlauf: kein heard() mehr (Review #10)', async () => {
  let release: () => void = () => {};
  let slow = false, hanging = false;
  const { l, heard, stream, total } = setup({
    vad: {
      probs: async (id: string, pcm: Float32Array) => {
        if (slow) { hanging = true; await new Promise<void>((r) => { release = r; }); }
        return fakeVad.probs(id, pcm);
      },
      reset: () => {},
    },
  });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-c', format: 'adts', mode: 'free' } });
  await stream('rem-c', frames([5, 10], [90, 20]));
  slow = true;
  // The pause that ends his sentence arrives in one piece; rating it hangs (Silero busy).
  l.handle({ type: 'dictation:chunk', payload: { id: 'rem-c', offset: total(), data: Buffer.from(frames([5, 30])).toString('base64') } });
  while (!hanging) await new Promise((r) => setTimeout(r, 2));
  l.handle({ type: 'dictation:cancel', payload: { id: 'rem-c' } });   // muted
  release();
  await new Promise((r) => setTimeout(r, 30)); await l.idle();
  assert.deepEqual(heard, []);
});

test('Halten (ptt) ist nie Echo: das Handy hat sie schon gestoppt', async () => {
  const { l, heard, stream, total } = setup({ speaking: () => 'wort wort wort.', interrupt: () => {}, gate: gateFake(false) });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-p', format: 'adts', mode: 'ptt' } });
  await stream('rem-p', frames([5, 5], [90, 20], [5, 5]));
  l.handle({ type: 'dictation:end', payload: { id: 'rem-p', totalBytes: total() } });
  await l.idle();
  assert.equal(heard.length, 1);
});

test('Echo-Messung: der Listener meldet je Antwort eine Zeile', async () => {
  let said: string | null = 'Game Build ist fertig.';
  const { l, logs, stream } = setup({ speaking: () => said, interrupt: () => {} });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-m', format: 'adts', mode: 'free' } });
  await stream('rem-m', frames([5, 60]));
  said = null;
  await stream('rem-m', frames([5, 10]));
  assert.ok(logs.some((m) => /echo probe: mean 0\.05/.test(m)), logs.join('\n'));
});

test('Sie ist schon still, wenn sein Satz endet: kein Unterbrechen, nur seine Worte', async () => {
  let said: string | null = 'Game Build ist fertig.';
  let interrupts = 0;
  // One word of live text while she still speaks: no interruption yet.
  // (Not a stop word: "Stopp" now stops her at once — 06.12.)
  const { l, heard, stream } = setup({ speaking: () => said, interrupt: () => { interrupts++; }, gate: armedGate(), transcribe: async (x) => (x.some((v) => v >= 0.5) ? 'Pinterest.' : '') });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-q', format: 'adts', mode: 'free' } });
  await stream('rem-q', frames([5, 10], [90, 20], [5, 10]));
  said = null;                                        // her piece is over before his turn ends
  await stream('rem-q', frames([5, 30]));
  assert.deepEqual(heard, ['Pinterest.']);
  assert.equal(interrupts, 0, 'nichts mehr zu unterbrechen');
});

test('Jede Rem-Aufnahme steht im Log: Start und Ende mit Bytes', async () => {
  const { l, logs, stream, total } = setup();
  l.handle({ type: 'dictation:start', payload: { id: 'rem-log', format: 'adts', mode: 'ptt' } });
  await stream('rem-log', frames([5, 5], [90, 20], [5, 5]));
  l.handle({ type: 'dictation:end', payload: { id: 'rem-log', totalBytes: total() } });
  await l.idle();
  assert.ok(logs.some((m) => m === '[rem] ears: rem-log started (ptt)'), logs.join('\n'));
  assert.ok(logs.some((m) => /^\[rem\] ears: rem-log ended \(\d+ bytes/.test(m)), logs.join('\n'));
});

// 05.12.: the phone hears the room — other voices became "his" sentences. His voice print decides.
function voiceFake(score: number | null) {
  const learned: number[] = [];
  return { learned, score: async () => score, learn: (p: Float32Array) => { learned.push(p.length); } };
}

test('Stimme: fremde Stimme (Kollege, Fernseher) wird nicht beantwortet', async () => {
  const voice = voiceFake(0.05);
  const { l, sent, heard, logs, stream } = setup({ voice });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-v1', format: 'adts', mode: 'free' } });
  await stream('rem-v1', frames([5, 10], [90, 40], [5, 30]));
  assert.deepEqual(heard, []);
  assert.ok(logs.some((m) => /not his voice \(0\.05/.test(m)), logs.join('\n'));
  assert.equal(of(sent, 'rem:partial').at(-1)?.text, '', 'die angezeigte Zeile wird geleert');
});

test('Stimme: seine Stimme zählt, und das Profil lernt aus klaren Treffern', async () => {
  const voice = voiceFake(0.72);
  const { l, heard, logs, stream } = setup({ voice });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-v2', format: 'adts', mode: 'free' } });
  await stream('rem-v2', frames([5, 10], [90, 40], [5, 30]));
  assert.equal(heard.length, 1);
  assert.equal(voice.learned.length, 1);
  assert.ok(logs.some((m) => /heard .*voice 0\.72/.test(m)), logs.join('\n'));
});

test('Stimme: Halten (ptt) und zu kurze Stücke werden nie geprüft', async () => {
  let asked = 0;
  const voice = { score: async () => { asked++; return 0.0; }, learn: () => {} };
  const { l, heard, stream, total } = setup({ voice });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-v3', format: 'adts', mode: 'ptt' } });
  await stream('rem-v3', frames([5, 5], [90, 40], [5, 5]));
  l.handle({ type: 'dictation:end', payload: { id: 'rem-v3', totalBytes: total() } });
  await l.idle();
  assert.equal(asked, 0);
  assert.equal(heard.length, 1);
});

test('Stimme: Echo-Tor nicht scharf, aber SEINE Stimme über ihrer → sie wird unterbrochen und er beantwortet', async () => {
  let interrupts = 0;
  const gate = gateFake(false);
  const { l, sent, heard, logs, stream } = setup({ speaking: () => 'Game Build ist fertig.', interrupt: () => { interrupts++; }, gate, voice: voiceFake(0.7) });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-v4', format: 'adts', mode: 'free' } });
  await stream('rem-v4', frames([5, 10], [90, 40], [5, 30]));
  assert.equal(interrupts, 1);
  assert.equal(heard.length, 1);
  assert.equal(of(sent, 'rem:speech_started').length, 1);
  assert.ok(logs.some((m) => /his voice over hers/.test(m)), logs.join('\n'));
});

test('Stimme: Echo-Tor scharf, aber nicht seine Stimme über ihrer → sie redet weiter', async () => {
  let interrupts = 0;
  const { l, heard, stream } = setup({ speaking: () => 'Game Build ist fertig.', interrupt: () => { interrupts++; }, gate: armedGate(), voice: voiceFake(0.38) });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-v5', format: 'adts', mode: 'free' } });
  await stream('rem-v5', frames([5, 10], [90, 40], [5, 30]));
  assert.equal(interrupts, 0, 'unsicher (0,38): unterbricht nicht');
  assert.equal(heard.length, 1, 'wird aber beantwortet');
});


// 06.12.: talked over, she just went silent — also on "mhm". Now: quieter at once, then the words decide.
function overlap(text: string, extra: Partial<ListenerDeps> = {}) {
  const ducks: boolean[] = [], whys: Array<string | undefined> = [], reacts: string[] = [];
  const h = setup({
    speaking: () => 'Game Build ist fertig. Soll ich die Tests starten?', gate: armedGate(),
    transcribe: async (x) => (x.some((v) => v >= 0.5) ? text : ''),
    duck: (on) => { ducks.push(on); }, interrupt: (why) => { whys.push(why); }, react: (k) => { reacts.push(k); },
    ...extra,
  });
  return { ...h, ducks, whys, reacts };
}

test('Reinreden: „Mhm, ja.“ über ihrer Stimme → leiser, dann wieder laut; sie redet weiter, nichts wird beantwortet', async () => {
  const { l, heard, logs, stream, ducks, whys } = overlap('Mhm, ja.');
  l.handle({ type: 'dictation:start', payload: { id: 'rem-o1', format: 'adts', mode: 'free' } });
  await stream('rem-o1', frames([5, 10], [90, 20], [5, 30]));
  assert.deepEqual(ducks, [true, false]);
  assert.deepEqual(whys, []);
  assert.deepEqual(heard, []);
  assert.ok(logs.some((m) => /backchannel/.test(m)), logs.join('\n'));
});

test('Reinreden: „Warte mal.“ → sie hört sofort auf (stop)', async () => {
  const { l, stream, ducks, whys } = overlap('Warte mal.');
  l.handle({ type: 'dictation:start', payload: { id: 'rem-o2', format: 'adts', mode: 'free' } });
  await stream('rem-o2', frames([5, 10], [90, 20], [5, 30]));
  assert.equal(ducks[0], true);
  assert.deepEqual(whys, ['stop']);
});

test('Reinreden: „Ja genau, aber mach das anders.“ mit seiner Stimme → echte Unterbrechung (talk), wird beantwortet', async () => {
  const { l, heard, stream, whys } = overlap('Ja genau, aber mach das anders.', { voice: voiceFake(0.7) });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-o3', format: 'adts', mode: 'free' } });
  await stream('rem-o3', frames([5, 10], [90, 40], [5, 30]));
  assert.deepEqual(whys, ['talk']);
  assert.equal(heard.length, 1);
});

test('Reinreden: fremde Stimme über ihrer → kurz leiser, dann wieder laut, kein Stopp', async () => {
  const { l, stream, ducks, whys } = overlap('Ja genau, aber mach das anders.', { voice: voiceFake(0.05) });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-o4', format: 'adts', mode: 'free' } });
  await stream('rem-o4', frames([5, 10], [90, 40], [5, 30]));
  assert.deepEqual(ducks, [true, false]);
  assert.deepEqual(whys, []);
});

test('Reinreden: ihr eigenes Echo → wieder laut, kein Stopp', async () => {
  const ducks: boolean[] = []; let interrupts = 0;
  const { l, stream } = setup({ speaking: () => HER, gate: armedGate(), duck: (on) => { ducks.push(on); }, interrupt: () => { interrupts++; } });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-o5', format: 'adts', mode: 'free' } });
  await stream('rem-o5', frames([5, 10], [90, 30], [5, 30]));
  assert.equal(interrupts, 0);
  assert.deepEqual(ducks, [true, false]);
});

test('Reinreden: er lacht („Haha.“) → sie lacht kurz mit und redet weiter', async () => {
  const { l, stream, ducks, whys, reacts, heard } = overlap('Haha.');
  l.handle({ type: 'dictation:start', payload: { id: 'rem-o6', format: 'adts', mode: 'free' } });
  await stream('rem-o6', frames([5, 10], [90, 20], [5, 30]));
  assert.deepEqual(reacts, ['laugh']);
  assert.deepEqual(whys, []);
  assert.deepEqual(ducks, [true, false]);
  assert.deepEqual(heard, []);
});

// 06.12.: she never says "mhm" while he tells something. A pause in a longer telling is her chance.
test('Pause: nach ≥ 4 s Sprache und 350 ms Stille → pause() einmal pro Pause; kurz davor nicht', async () => {
  const pauses: Array<{ text: string; ms: number }> = [];
  const { l, stream } = setup({ pause: (text, ms) => { pauses.push({ text, ms }); } });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-p1', format: 'adts', mode: 'free' } });
  // 2 s of speech, short pause: too early for a backchannel.
  await stream('rem-p1', frames([5, 5], [90, 65], [5, 15]));
  assert.equal(pauses.length, 0);
  // Another 3 s (5 s in all), then 400 ms of silence: one pause event, not repeated while it lasts.
  await stream('rem-p1', frames([90, 95], [5, 15]));
  assert.equal(pauses.length, 1);
  assert.ok(pauses[0].ms >= 4000, String(pauses[0].ms));
  assert.ok(pauses[0].text.length > 0);
});

test('Pause: nie beim Halten (ptt) und nie über ihrer Stimme', async () => {
  const pauses: string[] = [];
  const { l, stream } = setup({ pause: (t) => { pauses.push(t); }, speaking: () => 'Game Build ist fertig.', gate: armedGate(), interrupt: () => {} });
  l.handle({ type: 'dictation:start', payload: { id: 'rem-p2', format: 'adts', mode: 'ptt' } });
  await stream('rem-p2', frames([5, 5], [90, 160], [5, 15]));
  l.handle({ type: 'dictation:start', payload: { id: 'rem-p3', format: 'adts', mode: 'free' } });
  await stream('rem-p3', frames([5, 5], [90, 160], [5, 15]));
  assert.deepEqual(pauses, []);
});

test('paused(): wahr nur in einer Pause mitten im Satz', async () => {
  const { l, stream } = setup();
  assert.equal(l.paused(), false);
  l.handle({ type: 'dictation:start', payload: { id: 'rem-p4', format: 'adts', mode: 'free' } });
  await stream('rem-p4', frames([5, 5], [90, 40]));
  assert.equal(l.paused(), false, 'er spricht');
  await stream('rem-p4', frames([5, 15]));
  assert.equal(l.paused(), true);
});
