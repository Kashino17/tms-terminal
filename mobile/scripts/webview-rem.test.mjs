/**
 * Rem Live in der echten Seite (gebautes liquidDeckHtml), mit ECHTEN
 * Touch-Eingaben — element.click() übersprang den Fehler, dass der
 * Avatar-Renderer (pixi) den Touch in der Blase schluckte (Fold, 05.12.).
 * Läuft nur mit Playwright (TMS_VIZ_PW), sonst übersprungen.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const PW = process.env.TMS_VIZ_PW;

if (!PW) {
  test('Rem-Seitenprüfung übersprungen (kein Playwright)', { skip: 'TMS_VIZ_PW nicht gesetzt' }, () => {});
} else {
  const require = createRequire(join(PW, 'index.js'));
  const { chromium } = require('playwright');
  const avatarTs = readFileSync(join(here, '../src/season2/rem/remAvatar.ts'), 'utf8');
  const AVATAR = JSON.parse(avatarTs.slice(avatarTs.indexOf('= {') + 2, avatarTs.lastIndexOf(';')));

  async function boot() {
    const src = readFileSync(process.env.TMS_DECK_TS || join(here, '../src/season2/web/liquidDeckHtml.ts'), 'utf8');
    const html = JSON.parse(src.match(/export const LIQUID_DECK_HTML = (".*");\s*$/s)[1]);
    const file = join(tmpdir(), `tms-webview-rem-${process.pid}.html`);
    writeFileSync(file, html);
    const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader'] });
    const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // Like useRemLive: hands out the avatar, echoes minimize back to the page.
    await page.addInitScript(() => {
      // Counts what the avatar draws: a closed room must not render (field 05.12.: everything stuttered).
      window.__draws = 0;
      for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
        if (!C) continue;
        for (const f of ['drawElements', 'drawArrays']) {
          const orig = C.prototype[f];
          C.prototype[f] = function (...a) { window.__draws++; return orig.apply(this, a); };
        }
      }
      window.__posts = [];
      window.__msgs = [];
      window.ReactNativeWebView = { postMessage: (s) => {
        const m = JSON.parse(s); window.__posts.push(m.type); window.__msgs.push(m);
        if (m.type === 'rem:needAvatar') setTimeout(() => window.__giveAvatar && window.__giveAvatar(), 20);
        if (m.type === 'rem:minimize') setTimeout(() => window.TMSBridge.remCall('minimize', []), 20);
      } };
    });
    const load = async () => {
      await page.goto('file://' + file);
      await page.waitForTimeout(800);
      await page.evaluate((f) => { window.__giveAvatar = () => window.TMSBridge.remCall('avatar', [f]); }, AVATAR);
    };
    await load();
    return { browser, page, errors, reload: load };
  }

  const center = async (page, sel) => { const b = await page.locator(sel).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const tap = async (page, sel) => { const c = await center(page, sel); await page.touchscreen.tap(c.x, c.y); await page.waitForTimeout(600); };
  const isOpen = (page) => page.evaluate(() => document.querySelector('.rl').classList.contains('is-open'));
  /** A finger drag (touch events via CDP, like the WebView gets them). */
  async function drag(page, sel, dx, dy) {
    const c = await center(page, sel);
    const cdp = await page.context().newCDPSession(page);
    const pt = (x, y) => [{ x, y, id: 1 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(c.x, c.y) });
    for (let i = 1; i <= 8; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(c.x + (dx * i) / 8, c.y + (dy * i) / 8) });
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(500);
  }

  /** A finger that stays down for `ms` (touch events via CDP). */
  async function press(page, sel, ms) {
    const c = await center(page, sel);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x, y: c.y, id: 1 }] });
    await page.waitForTimeout(ms);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(300);
  }
  const holds = (page) => page.evaluate(() => window.__msgs.filter((m) => m.type === 'rem:hold').map((m) => m.payload));

  test('Orb halten → rem:hold down, loslassen → up; ein kurzer Tipp bleibt ein Tipp', async () => {
    const { browser, page, errors } = await boot();
    try {
      await tap(page, '.rl-fab');
      await page.waitForTimeout(2500);
      await press(page, '.rl-orb', 700);
      assert.deepEqual(await holds(page), [{ down: true, where: 'orb' }, { down: false, where: 'orb' }]);
      // While Rem speaks a short tap still interrupts her — and is no hold.
      await page.evaluate(() => window.TMSBridge.remCall('setState', ['speak']));
      const before = await page.evaluate(() => window.__posts.filter((t) => t === 'rem:stop').length);
      await press(page, '.rl-orb', 80);
      assert.equal((await holds(page)).length, 2, 'kein neues Halten');
      assert.equal(await page.evaluate(() => window.__posts.filter((t) => t === 'rem:stop').length), before + 1, 'Tipp unterbricht');
      // Held: the orb shows it.
      await page.evaluate(() => window.TMSBridge.remCall('holding', [true]));
      assert.equal(await page.evaluate(() => document.querySelector('.rl').classList.contains('is-holding')), true);
      await page.evaluate(() => window.TMSBridge.remCall('holding', [false]));
      assert.equal(await page.evaluate(() => document.querySelector('.rl').classList.contains('is-holding')), false);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });

  test('Live-Text: während er spricht grau, das Endergebnis hell', async () => {
    const { browser, page, errors } = await boot();
    try {
      await tap(page, '.rl-fab');
      await page.waitForTimeout(2500);
      await page.evaluate(() => window.TMSBridge.remCall('you', ['Was läuft gerade bei', false]));
      const live = await page.evaluate(() => ({ cls: document.querySelector('.rl-you').classList.contains('is-live'), text: document.querySelector('.rl-you p').textContent }));
      assert.equal(live.cls, true);
      assert.match(live.text, /Was läuft gerade bei/);
      await page.evaluate(() => window.TMSBridge.remCall('you', ['Was läuft gerade bei Improve LP?', true]));
      const fin = await page.evaluate(() => ({ cls: document.querySelector('.rl-you').classList.contains('is-live'), text: document.querySelector('.rl-you p').textContent }));
      assert.equal(fin.cls, false);
      assert.match(fin.text, /Improve LP\?/);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });

  test('Kreis halten spricht, kurzes Ziehen verschiebt, Tipp öffnet', async () => {
    const { browser, page, errors } = await boot();
    try {
      await press(page, '.rl-fab', 700);
      assert.deepEqual(await holds(page), [{ down: true, where: 'circle' }, { down: false, where: 'circle' }]);
      assert.equal(await page.evaluate(() => window.__posts.includes('rem:open')), false, 'Halten öffnet den Raum nicht');
      const before = await page.evaluate(() => document.querySelector('.rl-fab').getBoundingClientRect().left);
      await drag(page, '.rl-fab', -120, 0);
      const after = await page.evaluate(() => document.querySelector('.rl-fab').getBoundingClientRect().left);
      assert.ok(before - after > 80, `verschoben: ${before} → ${after}`);
      assert.equal((await holds(page)).length, 2, 'Ziehen ist kein Halten');
      assert.equal(await page.evaluate(() => window.__posts.includes('rem:open')), false, 'Ziehen öffnet nicht');
      await tap(page, '.rl-fab');
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => window.__posts.includes('rem:open')), true, 'Tipp öffnet den Raum');
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });

  test('Sprechblase zeigt Live-Text und Rems Antwort, blendet 4 s danach aus', async () => {
    const { browser, page, errors } = await boot();
    try {
      const st = () => page.evaluate(() => {
        const t = document.querySelector('.rl-talk');
        return { on: t.classList.contains('is-on'), you: t.querySelector('.rl-talk__you p').textContent, live: t.querySelector('.rl-talk__you').classList.contains('is-live'), rem: t.querySelector('.rl-talk__rem').hidden ? '' : t.querySelector('.rl-talk__rem p').textContent };
      });
      await page.evaluate(() => window.TMSBridge.remCall('say', [{ you: 'Was macht', youFinal: false }]));
      assert.deepEqual(await st(), { on: true, you: 'Was macht', live: true, rem: '' });
      await page.evaluate(() => window.TMSBridge.remCall('say', [{ you: 'Was macht Game Build?', youFinal: true }]));
      await page.evaluate(() => window.TMSBridge.remCall('say', [{ rem: 'Game Build baut noch.' }]));
      await page.evaluate(() => window.TMSBridge.remCall('say', [{ rem: 'Ich sag Bescheid.' }]));
      assert.deepEqual(await st(), { on: true, you: 'Was macht Game Build?', live: false, rem: 'Game Build baut noch. Ich sag Bescheid.' });
      await page.evaluate(() => window.TMSBridge.remCall('say', [{ done: true }]));
      await page.waitForTimeout(3000);
      assert.equal((await st()).on, true, 'noch sichtbar nach 3 s');
      await page.waitForTimeout(1500);
      assert.equal((await st()).on, false, 'nach 4 s weg');
      // A note (old Mac, too short) stands alone.
      await page.evaluate(() => window.TMSBridge.remCall('say', [{ note: 'Zu kurz – halt mich gedrückt, solange du sprichst.' }]));
      const n = await st();
      assert.equal(n.on, true); assert.match(n.you, /Zu kurz/); assert.equal(n.rem, '');
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });

  test('Sprechblase kompakt: lange Antwort zeigt nur das Ende, ─ klappt ein (gemerkt), Tipp öffnet den Verlauf', async () => {
    const { browser, page, errors, reload } = await boot();
    try {
      const say = (o) => page.evaluate((x) => window.TMSBridge.remCall('say', [x]), o);
      await say({ you: 'Wie läuft es?', youFinal: true });
      const long = Array.from({ length: 40 }, (_, i) => `Satz${i}`).join(' ') + ' Ende.';
      await say({ rem: long });
      const remP = await page.evaluate(() => document.querySelector('.rl-talk__rem p').textContent);
      assert.ok(remP.length < 110, `nur das Ende: ${remP.length}`);
      assert.match(remP, /^… .*Ende\.$/);
      const h1 = await page.evaluate(() => document.querySelector('.rl-talk').getBoundingClientRect().height);
      assert.ok(h1 < 200, `Blase klein: ${h1}`);
      // ─ folds it to a chip, which remembers itself
      await tap(page, '.rl-talk__hide');
      const mini = await page.evaluate(() => { const t = document.querySelector('.rl-talk'); return { mini: t.classList.contains('is-mini'), h: t.getBoundingClientRect().height, chip: t.querySelector('.rl-talk__chip span').textContent }; });
      assert.equal(mini.mini, true); assert.ok(mini.h < 45, `Chip flach: ${mini.h}`); assert.match(mini.chip, /Ende\./);
      await reload();
      await say({ you: 'Und jetzt?', youFinal: true });
      assert.equal(await page.evaluate(() => document.querySelector('.rl-talk').classList.contains('is-mini')), true, 'eingeklappt bleibt');
      await tap(page, '.rl-talk__chip');
      assert.equal(await page.evaluate(() => document.querySelector('.rl-talk').classList.contains('is-mini')), false, 'Tipp klappt auf');
      // Tap on the words: the whole conversation, across reloads
      await say({ rem: 'Alles fertig.' });
      await tap(page, '.rl-talk__rem');
      const msgs = await page.evaluate(() => [...document.querySelectorAll('.rl-hist.is-on .rl-hist__m')].map((m) => m.className.replace('rl-hist__m ', '') + ':' + m.querySelector('p').textContent));
      assert.deepEqual(msgs.slice(-4).map((m) => m.slice(0, 20)), ['is-you:Wie läuft es?', 'is-rem:Satz0 Satz1 S', 'is-you:Und jetzt?', 'is-rem:Alles fertig.']);
      await tap(page, '[data-h="close"]');
      assert.equal(await page.evaluate(() => document.querySelector('.rl-hist').classList.contains('is-on')), false);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });

  test('Sprechblase wandert beim Ziehen des Kreises mit (springt nicht erst danach)', async () => {
    const { browser, page, errors } = await boot();
    try {
      await page.evaluate(() => window.TMSBridge.remCall('say', [{ you: 'Hallo', youFinal: true }]));
      await page.waitForTimeout(600);
      const gap = () => page.evaluate(() => { const a = document.querySelector('.rl-fab').getBoundingClientRect(), b = document.querySelector('.rl-talk').getBoundingClientRect(); return Math.round(b.top - a.top); });
      const before = await gap();
      const c = await center(page, '.rl-fab');
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x, y: c.y, id: 1 }] });
      for (let i = 1; i <= 6; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: c.x, y: c.y - 30 * i, id: 1 }] }); await page.waitForTimeout(16); }
      const mid = await gap();   // finger still down
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      assert.ok(Math.abs(mid - before) < 4, `mitten im Ziehen gleicher Abstand: ${before} → ${mid}`);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });

  // Feld 05.12.: „Mute geht nicht“ — der Fingertipp traf das Symbol, der erste Handler ersetzte es,
  // der zweite fand vom entfernten Symbol aus keinen Knopf mehr: die App erfuhr nie davon.
  test('Stumm: ein Fingertipp aufs Symbol schaltet wirklich stumm und wieder an', async () => {
    const { browser, page, errors } = await boot();
    try {
      await tap(page, '.rl-fab');
      const mics = () => page.evaluate(() => window.__msgs.filter((m) => m.type === 'rem:mic').map((m) => m.payload.muted));
      const icon = '[data-act="mute"] svg';
      await tap(page, icon);
      assert.deepEqual(await mics(), [true], 'stumm gemeldet');
      assert.equal(await page.evaluate(() => document.querySelector('[data-act="mute"]').classList.contains('is-off')), true);
      await tap(page, icon);
      assert.deepEqual(await mics(), [true, false], 'wieder an gemeldet');
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });

  test('Raum: Verlauf-Knopf zeigt, was im Raum gesagt wurde', async () => {
    const { browser, page, errors } = await boot();
    try {
      await tap(page, '.rl-fab');
      await page.evaluate(() => { window.TMSBridge.remCall('you', ['Was ist los?', true]); window.TMSBridge.remCall('speak', [{ turn: 7, seq: 0, text: 'Nichts.', ms: 300, envelope: [] }]); window.TMSBridge.remCall('speak', [{ turn: 7, seq: 1, text: 'Alles ruhig.', ms: 300, envelope: [] }]); });
      await tap(page, '[data-act="history"]');
      const msgs = await page.evaluate(() => [...document.querySelectorAll('.rl-hist.is-on .rl-hist__m p')].map((p) => p.textContent));
      assert.deepEqual(msgs.slice(-2), ['Was ist los?', 'Nichts. Alles ruhig.']);
      // Leeren: the list AND Rem's memory on the Mac (she starts fresh)
      await tap(page, '.rl-hist__clear');
      assert.equal(await page.evaluate(() => document.querySelectorAll('.rl-hist.is-on .rl-hist__m').length), 0);
      assert.equal(await page.evaluate(() => window.__posts.filter((t) => t === 'rem:forget').length), 1, 'Gedächtnis auf dem Mac gelöscht');
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });

  test('Raum zu: wörtliches Senden zeigt die Leiste an der Sprechblase, ✕ stoppt', async () => {
    const { browser, page, errors } = await boot();
    try {
      await page.evaluate(() => window.TMSBridge.remCall('confirm', [{ id: 'c1', text: 'Mach weiter.', target: { id: 't1', name: 'Pinterest', device: 'Mac' } }]));
      await page.waitForTimeout(200);
      const shown = await page.evaluate(() => ({ on: document.querySelector('.rl-talk').classList.contains('is-on'), text: document.querySelector('.rl-talk__text')?.textContent }));
      assert.deepEqual(shown, { on: true, text: 'Mach weiter.' });
      await tap(page, '.rl-talk__x');
      const sent = await page.evaluate(() => window.__msgs.filter((m) => m.type === 'rem:confirm').map((m) => m.payload));
      assert.deepEqual(sent, [{ id: 'c1', ok: false }]);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });

  test('Einstellungen › Diktat › Bubble: „Rem überall“ und „Meldungen vorlesen“ schalten', async () => {
    const { browser, page, errors } = await boot();
    try {
      await page.evaluate(() => { document.body.classList.remove('is-locked'); show('settings'); window.__settingsOpen('diktat'); });
      await page.evaluate(() => document.querySelector('[data-st-act="dw:tab:bubble"]').click());
      await page.evaluate(() => window.TMSBridge.bubbleStatus({ serviceOn: true, bound: true, enabled: true, snoozedUntil: 0, keepAlive: true, notifications: true, remEverywhere: false, remAnnounce: true }));
      const rows = () => page.evaluate(() => [...document.querySelectorAll('[data-st-row^="rem-"]')].map((r) => r.dataset.stRow));
      assert.deepEqual(await rows(), ['rem-everywhere'], 'Vorlesen erst, wenn Rem überall an ist');
      const sent = () => page.evaluate(() => window.__msgs.filter((m) => m.type === 'bubble:rem').map((m) => m.payload));
      await page.evaluate(() => document.querySelector('[data-st-switch="bubble.remEverywhere"]').click());
      assert.deepEqual(await sent(), [{ key: 'remEverywhere', value: true }]);
      assert.deepEqual(await rows(), ['rem-everywhere', 'rem-announce']);
      await page.evaluate(() => document.querySelector('[data-st-switch="bubble.remAnnounce"]').click());
      assert.deepEqual(await sent(), [{ key: 'remEverywhere', value: true }, { key: 'remAnnounce', value: false }]);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });

  test('Raum zu: die Figur zeichnet nicht mehr — minimiert (Blase) schon', async () => {
    const { browser, page, errors } = await boot();
    const drawsIn = async (ms) => { await page.evaluate(() => { window.__draws = 0; }); await page.waitForTimeout(ms); return page.evaluate(() => window.__draws); };
    try {
      await tap(page, '.rl-fab');
      await page.waitForTimeout(2500);   // avatar loads into the room
      assert.ok(await drawsIn(500) > 0, 'offen: sie lebt');
      await tap(page, '.rl [data-act="min"]');
      assert.ok(await drawsIn(500) > 0, 'minimiert: die Blase zeigt sie');
      await tap(page, '.rl-bubble');
      await tap(page, '.rl [data-act="end"]');
      await page.waitForTimeout(800);    // closing transition
      assert.equal(await drawsIn(1000), 0, 'geschlossen: keine Bilder mehr');
      await tap(page, '.rl-fab');
      await page.waitForTimeout(800);
      assert.ok(await drawsIn(500) > 0, 'wieder offen: sie lebt wieder');
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });

  test('minimiert: ein Fingertipp auf die Rem-Blase öffnet den Raum wieder', async () => {
    const { browser, page, errors } = await boot();
    try {
      await tap(page, '.rl-fab');
      await page.waitForTimeout(2500);   // avatar loads into the room
      assert.equal(await isOpen(page), true, 'Raum offen');
      await tap(page, '.rl [data-act="min"]');
      assert.equal(await isOpen(page), false, 'minimiert');
      await tap(page, '.rl-bubble');
      assert.equal(await isOpen(page), true, 'Blase angetippt → Raum wieder offen');
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });

  test('Rem-Kreis lässt sich frei verschieben, öffnet dabei nicht und bleibt nach Neuladen dort', async () => {
    const { browser, page, errors, reload } = await boot();
    try {
      const before = await center(page, '.rl-fab');
      await drag(page, '.rl-fab', -220, -300);
      const after = await center(page, '.rl-fab');
      assert.ok(Math.abs(after.x - (before.x - 220)) < 6 && Math.abs(after.y - (before.y - 300)) < 6, `verschoben: ${JSON.stringify({ before, after })}`);
      assert.equal(await isOpen(page), false, 'Ziehen öffnet den Raum nicht');
      // Out of the screen: stays reachable.
      await drag(page, '.rl-fab', -600, 0);
      const edge = await page.locator('.rl-fab').boundingBox();
      assert.ok(edge.x >= 0, `bleibt im Bild (x ${edge.x})`);
      const placed = await center(page, '.rl-fab');
      await reload();
      const again = await center(page, '.rl-fab');
      assert.ok(Math.abs(again.x - placed.x) < 3 && Math.abs(again.y - placed.y) < 3, 'Position gemerkt');
      // The bubble appears where the circle was put, and can be dragged too.
      await tap(page, '.rl-fab');
      await page.waitForTimeout(2500);
      await tap(page, '.rl [data-act="min"]');
      const bub = await center(page, '.rl-bubble');
      // At a screen edge the bigger bubble (78 vs 58 px) is pushed in by up to the size difference.
      assert.ok(Math.abs(bub.x - again.x) <= 11 && Math.abs(bub.y - again.y) <= 11, `Blase am selben Ort: ${JSON.stringify({ bub, again })}`);
      await drag(page, '.rl-bubble', 150, 200);
      const moved = await center(page, '.rl-bubble');
      assert.ok(Math.abs(moved.x - (bub.x + 150)) < 6 && Math.abs(moved.y - (bub.y + 200)) < 6, 'Blase verschoben');
      assert.equal(await isOpen(page), false, 'Ziehen der Blase öffnet nicht');
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });

  // 06.12.: the panel showed only the last 30 rows, and rows wider than the panel broke into stray lines.
  test('Terminal-Paneel: ganzer Verlauf, jede Zeile in voller Breite (skaliert, nie umgebrochen), unten geöffnet', async () => {
    const { browser, page } = await boot();
    try {
      await tap(page, '.rl-fab');
      const lines = Array.from({ length: 120 }, (_, i) => i === 0 ? 'ANFANG des Verlaufs' : `  - Zeile ${i}: bis sie fertig gesprochen hat. Erst dann geht er aus.`.padEnd(64, '.').slice(0, 64));
      await page.evaluate((ls) => window.TMSBridge.remCall('panel', [{ kind: 'terminal', terminal: 's1', name: 'Rems room', lines: ls, cols: 64 }]), lines);
      await page.waitForTimeout(400);
      const r = await page.evaluate(() => {
        const el = document.querySelector('.rl-term.is-live');
        const body = el.closest('.rl-panel__body');
        const lns = [...el.querySelectorAll('.ln')];
        const h = lns.map((l) => l.getBoundingClientRect().height);
        return { n: lns.length, wrapped: h.filter((x) => x > Math.min(...h) * 1.5).length, overflow: lns.filter((l) => l.scrollWidth > l.clientWidth + 1).length,
          atBottom: body.scrollTop + body.clientHeight >= body.scrollHeight - 4, first: lns[0].textContent, font: getComputedStyle(el).fontSize };
      });
      assert.equal(r.n, 120);
      assert.equal(r.first, 'ANFANG des Verlaufs');
      assert.equal(r.wrapped, 0, 'keine Zeile bricht um');
      assert.equal(r.overflow, 0, 'keine Zeile wird abgeschnitten: ' + r.font);
      assert.ok(r.atBottom, 'öffnet beim Neuesten');
    } finally { await browser.close(); }
  });

  // 06.12.: muted to dictate in a terminal, the mute outlived three reopenings — Rem "heard nothing".
  test('Stumm gilt nur für einen Besuch: Raum minimieren und wieder öffnen hört wieder zu', async () => {
    const { browser, page } = await boot();
    try {
      await tap(page, '.rl-fab');
      await tap(page, '[data-act="mute"]');
      assert.ok(await page.evaluate(() => document.querySelector('[data-act="mute"]').classList.contains('is-off')));
      await tap(page, '[data-act="min"]');
      await page.waitForTimeout(400);
      await page.evaluate(() => { window.__msgs.length = 0; });
      await tap(page, '.rl-bubble');
      const r = await page.evaluate(() => ({ off: document.querySelector('[data-act="mute"]').classList.contains('is-off'), msgs: window.__msgs.map((m) => m.type + (m.type === 'rem:mic' ? ':' + m.payload.muted : '')) }));
      assert.equal(r.off, false, 'Knopf zeigt wieder an');
      assert.ok(r.msgs.indexOf('rem:mic:false') >= 0 && r.msgs.indexOf('rem:mic:false') < r.msgs.indexOf('rem:open'), JSON.stringify(r.msgs));
    } finally { await browser.close(); }
  });

  // 06.12.: Rem words instructions herself — the card says so and gives time to read before it goes.
  test('Senden-Karte: „Von Rem formuliert“ mit eigener Zeit (secs), Stopp hält es auf', async () => {
    const { browser, page } = await boot();
    try {
      await tap(page, '.rl-fab');
      await page.evaluate(() => window.TMSBridge.remCall('confirm', [{ id: 'k1', text: 'Mach die Verknappung maximal, damit die Leute direkt kaufen.', own: true, secs: 7, target: { id: 'a', name: 'Improve LP', device: 'Mac' } }]));
      await page.waitForTimeout(300);
      const r = await page.evaluate(() => ({ label: document.querySelector('.rl-verb__label')?.textContent?.trim(), hint: document.querySelector('.rl-verb__hint')?.textContent }));
      assert.equal(r.label, 'Von Rem formuliert');
      assert.match(r.hint, /7 s/);
      await page.waitForTimeout(3500);
      assert.ok(!(await page.evaluate(() => window.__msgs.some((m) => m.type === 'rem:confirm'))), 'nach 3 s noch nicht gesendet');
      await page.evaluate(() => document.querySelector('[data-stop]').click());
      await page.waitForTimeout(200);
      const sent = await page.evaluate(() => window.__msgs.filter((m) => m.type === 'rem:confirm').map((m) => m.payload));
      assert.deepEqual(sent, [{ id: 'k1', ok: false }]);
    } finally { await browser.close(); }
  });
}
