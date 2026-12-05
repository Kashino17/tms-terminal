import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRemConnection, type SessionLike, type ListenerCtl } from './hub';

function stub() {
  const calls: string[] = [];
  const s: SessionLike = {
    open: (g) => calls.push(`open ${!!g}`), close: () => calls.push('close'), hear: (t) => calls.push(`hear ${t}`),
    stop: () => calls.push('stop'), played: (n) => calls.push(`played ${n}`), confirm: (id, ok) => calls.push(`confirm ${id} ${ok}`),
    dispose: () => calls.push('dispose'), isOpen: true,
  };
  return { s, calls };
}

test('rem:* Nachrichten gehen an die Sitzung, andere nicht', () => {
  const { s, calls } = stub();
  const peers: string[] = [];
  const c = createRemConnection(() => {}, { session: () => s, setPeers: (d, l) => peers.push(`${d}:${l.length}`) });
  assert.equal(c.handle({ type: 'rem:open', payload: { greet: true } }), true);
  c.handle({ type: 'rem:type', payload: { text: 'hallo' } });
  c.handle({ type: 'rem:played', payload: { seq: 3 } });
  c.handle({ type: 'rem:confirm', payload: { id: 'k1', ok: false } });
  c.handle({ type: 'rem:peers', payload: { device: 'Windows', terminals: [{ id: 'w', name: 'T7', device: 'Windows', cli: null, state: 'idle', line: '' }] } });
  c.handle({ type: 'rem:stop' });
  c.handle({ type: 'rem:close' });
  assert.equal(c.handle({ type: 'clipboard:list' }), false);
  assert.deepEqual(calls, ['open true', 'hear hallo', 'played 3', 'confirm k1 false', 'stop', 'close']);
  assert.deepEqual(peers, ['Windows:1']);
});

/** A listener stand-in: claims what the real one claims, lets the test play "heard". */
function fakeListener() {
  const got: string[] = [];
  let heard: (t: string) => void = () => {};
  return {
    got,
    hear: (t: string) => heard(t),
    listener: (_send: unknown, h: (t: string) => void) => {
      heard = h;
      return {
        handle: (m: { type?: unknown; payload?: unknown }) => {
          const id = String((m.payload as { id?: unknown } | undefined)?.id ?? '');
          const mine = (String(m.type).startsWith('dictation:') && id.startsWith('rem-')) || m.type === 'rem:ptt_end';
          if (mine) got.push(String(m.type));
          return mine;
        },
        dispose: () => got.push('dispose'),
      };
    },
  };
}

test('rem-Diktat geht an den Zuhörer, normales Diktat nicht', () => {
  const { s } = stub();
  const f = fakeListener();
  const c = createRemConnection(() => {}, { session: () => s, setPeers: () => {}, listener: f.listener });
  assert.equal(c.handle({ type: 'dictation:start', payload: { id: 'rem-a1', format: 'adts' } }), true);
  assert.equal(c.handle({ type: 'dictation:start', payload: { id: 'd-7', format: 'adts' } }), false);
  assert.deepEqual(f.got, ['dictation:start']);
});

test('rem:ptt_end erreicht den Zuhörer', () => {
  const { s } = stub();
  const f = fakeListener();
  const c = createRemConnection(() => {}, { session: () => s, setPeers: () => {}, listener: f.listener });
  assert.equal(c.handle({ type: 'rem:ptt_end', payload: { id: 'rem-a1' } }), true);
  assert.deepEqual(f.got, ['rem:ptt_end']);
});

test('Gehörtes erreicht die Sitzung nur bei offenem Raum', () => {
  const { s, calls } = stub();
  const f = fakeListener();
  const c = createRemConnection(() => {}, { session: () => s, setPeers: () => {}, listener: f.listener });
  c.handle({ type: 'dictation:start', payload: { id: 'rem-a1' } });
  f.hear('zu früh');
  c.handle({ type: 'rem:open', payload: {} });
  f.hear('Was machen meine Terminals?');
  assert.deepEqual(calls, ['open false', 'hear Was machen meine Terminals?']);
  c.dispose();
});

test('second connection does not double announcements', () => {
  const opts: Array<{ announce(): boolean }> = [];
  const mk = () => createRemConnection(() => {}, { session: (_send, o) => { opts.push(o!); return stub().s; }, setPeers: () => {}, listener: fakeListener().listener });
  const room = mk(), bubble = mk();
  room.handle({ type: 'rem:open', payload: {} });
  bubble.handle({ type: 'rem:open', payload: { background: true } });
  const [roomO, bubbleO] = opts;
  assert.equal(roomO.announce(), true, 'der Raum meldet');
  assert.equal(bubbleO.announce(), false, 'die Blase schweigt, solange ein Raum offen ist');
  room.handle({ type: 'rem:close' });
  assert.equal(bubbleO.announce(), true, 'Raum zu → die Blase meldet');
  room.dispose(); bubble.dispose();
});

test('Blase mit „Meldungen vorlesen“ aus: meldet nie von sich aus, antwortet aber', () => {
  const opts: Array<{ announce(): boolean }> = [];
  const c = createRemConnection(() => {}, { session: (_send, o) => { opts.push(o!); return stub().s; }, setPeers: () => {}, listener: fakeListener().listener });
  c.handle({ type: 'rem:open', payload: { background: true, announce: false } });
  assert.equal(opts[0].announce(), false);
  // Switched on again (the bubble re-opens with the new setting).
  c.handle({ type: 'rem:open', payload: { background: true } });
  assert.equal(opts[0].announce(), true);
  c.dispose();
});

test('Verbindung weg → Sitzung wird aufgeräumt', () => {
  const { s, calls } = stub();
  const c = createRemConnection(() => {}, { session: () => s, setPeers: () => {} });
  c.handle({ type: 'rem:open', payload: {} });
  c.dispose();
  assert.equal(calls[calls.length - 1], 'dispose');
});

test('Raum auf → die Stimme wird schon geladen (erster Satz ohne Kaltstart)', () => {
  const { s } = stub();
  let warmed = 0;
  const c = createRemConnection(() => {}, { session: () => s, setPeers: () => {}, prewarm: () => { warmed++; } });
  c.handle({ type: 'rem:open', payload: {} });
  assert.equal(warmed, 1);
  c.dispose();
});

test('rem:vad: Messwerte des Handy-Mikros landen im Server-Protokoll', () => {
  const { s } = stub();
  const lines: string[] = [];
  const c = createRemConnection(() => {}, { session: () => s, setPeers: () => {}, log: (l) => lines.push(l) });
  assert.equal(c.handle({ type: 'rem:vad', payload: { why: 'pause', ms: 2300, peak: -12, floor: -41, speech: -18 } }), true);
  assert.deepEqual(lines, ['[rem] mic pause after 2300ms — floor -41 dB, voice -18 dB, peak -12 dB']);
});

test('Zuhörer kennt ihre laufende Stimme, Unterbrechen erreicht die Sitzung', () => {
  const { s, calls } = stub();
  (s as SessionLike & { interrupt(): void }).interrupt = () => calls.push('interrupt');
  const h: { ctl?: ListenerCtl; send?: (m: never) => void } = {};
  const c = createRemConnection(() => {}, {
    session: (send) => { h.send = send as never; return s; },
    setPeers: () => {},
    listener: (_send, _h, k) => { h.ctl = k; return { handle: () => false, dispose: () => {} }; },
  });
  c.handle({ type: 'rem:open', payload: {} });
  c.handle({ type: 'dictation:start', payload: { id: 'rem-x', format: 'adts' } });
  const ctl = h.ctl!;
  assert.ok(ctl);
  assert.equal(ctl.speaking(), null);
  h.send!({ type: 'rem:speech', payload: { turn: 1, seq: 0, text: 'Hallo du.', audio: 'eA==', ms: 5000, envelope: [], last: false, lang: 'german' } } as never);
  c.handle({ type: 'rem:played', payload: { seq: 0 } });
  assert.equal(ctl.speaking(), 'Hallo du.');
  c.handle({ type: 'rem:stop' });
  assert.equal(ctl.speaking(), null, 'gestoppt = still');
  assert.equal(ctl.recent(), 'Hallo du.', 'ihr Nachhall zählt noch kurz');
  ctl.interrupt();
  assert.ok(calls.includes('interrupt'));
});

test('rem:log vom Handy landet im Server-Log (einzeilig, gekürzt)', () => {
  const { s } = stub();
  const logs: string[] = [];
  const c = createRemConnection(() => {}, { session: () => s, setPeers: () => {}, log: (l) => logs.push(l) });
  assert.equal(c.handle({ type: 'rem:log', payload: { text: 'RemMic start failed: busy\nzweite Zeile' } }), true);
  c.handle({ type: 'rem:log', payload: { text: 'x'.repeat(500) } });
  assert.equal(logs[0], '[rem] phone: RemMic start failed: busy zweite Zeile');
  assert.ok(logs[1].length <= 13 + 300);
});

test('Raum auf/zu steht im Log (Vordergrund oder Blase)', () => {
  const { s } = stub();
  const logs: string[] = [];
  const c = createRemConnection(() => {}, { session: () => s, setPeers: () => {}, log: (l) => logs.push(l) });
  c.handle({ type: 'rem:open', payload: { greet: false } });
  c.handle({ type: 'rem:close' });
  c.handle({ type: 'rem:open', payload: { background: true, announce: false } });
  assert.deepEqual(logs.filter((l) => /room/.test(l)), ['[rem] room open (app)', '[rem] room closed', '[rem] room open (bubble, quiet)']);
});

// 06.12.: talked over → quieter at once, laugh along, "Oh – sorry, sag du." — wired through the hub.
test('Reinreden: duck geht ans Handy, Lachen und Unterbrechen-Grund an die Sitzung, Clips beim Öffnen', () => {
  const { s, calls } = stub();
  const sx = s as SessionLike & { interrupt(why?: string): void; react(k: string): boolean; sendClips(): void };
  sx.interrupt = (why) => { calls.push(`interrupt ${why}`); };
  sx.react = (k) => { calls.push(`react ${k}`); return true; };
  sx.sendClips = () => { calls.push('clips'); };
  const out: Array<{ type: string; payload?: unknown }> = [];
  const h: { ctl?: ListenerCtl } = {};
  const c = createRemConnection((m) => out.push(m as never), {
    session: () => s, setPeers: () => {},
    listener: (_send, _h, k) => { h.ctl = k; return { handle: () => false, dispose: () => {} }; },
  });
  c.handle({ type: 'rem:open', payload: {} });
  c.handle({ type: 'dictation:start', payload: { id: 'rem-y', format: 'adts' } });
  h.ctl!.duck(true);
  h.ctl!.react('laugh');
  h.ctl!.interrupt('stop');
  assert.deepEqual(out.filter((m) => m.type === 'rem:duck').map((m) => m.payload), [{ on: true }]);
  assert.deepEqual(calls, ['open false', 'clips', 'react laugh', 'interrupt stop']);
  c.handle({ type: 'rem:close' });
  c.handle({ type: 'rem:open', payload: {} });
  assert.equal(calls.filter((x) => x === 'clips').length, 1, 'Clips nur einmal pro Verbindung');
});

test('Pause in seiner Erzählung geht an die Sitzung, mit „noch still?“ vom Zuhörer', async () => {
  const { s, calls } = stub();
  let still: (() => boolean) | null = null;
  (s as SessionLike & { backchannel(t: string, q: () => boolean): Promise<void> }).backchannel = async (t, q) => { calls.push(`bc ${t}`); still = q; };
  const h: { ctl?: ListenerCtl } = {};
  const c = createRemConnection(() => {}, {
    session: () => s, setPeers: () => {},
    listener: (_send, _h, k) => { h.ctl = k; return { handle: () => false, dispose: () => {}, paused: () => true }; },
  });
  c.handle({ type: 'rem:open', payload: {} });
  c.handle({ type: 'dictation:start', payload: { id: 'rem-z', format: 'adts' } });
  h.ctl!.pause('und dann war der Laden zu', 5000);
  assert.ok(calls.includes('bc und dann war der Laden zu'));
  assert.equal(still!(), true);
});

test('Er redet über ihr „mhm“ (nur ein Clip läuft): keine Unterbrechung, kein „sorry“', () => {
  const { s, calls } = stub();
  (s as SessionLike & { interrupt(why?: string): void }).interrupt = (why) => { calls.push(`interrupt ${why}`); };
  const h: { ctl?: ListenerCtl; send?: (m: never) => void } = {};
  const out: Array<{ type: string; payload?: unknown }> = [];
  const c = createRemConnection((m) => out.push(m as never), {
    session: (send) => { h.send = send as never; return s; }, setPeers: () => {},
    listener: (_send, _h, k) => { h.ctl = k; return { handle: () => false, dispose: () => {} }; },
  });
  c.handle({ type: 'rem:open', payload: {} });
  c.handle({ type: 'dictation:start', payload: { id: 'rem-c', format: 'adts' } });
  h.send!({ type: 'rem:clip', payload: { id: 'm', text: 'Mhm.', ms: 400 } } as never);
  assert.equal(h.ctl!.speaking(), 'Mhm.');
  h.ctl!.interrupt('talk');
  assert.ok(!calls.some((x) => x.startsWith('interrupt')), calls.join(','));
  assert.deepEqual(out.filter((m) => m.type === 'rem:duck').map((m) => m.payload), [{ on: false }], 'wieder laut');
});
