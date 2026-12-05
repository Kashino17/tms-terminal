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
      window.__posts = [];
      window.ReactNativeWebView = { postMessage: (s) => {
        const m = JSON.parse(s); window.__posts.push(m.type);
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
}
