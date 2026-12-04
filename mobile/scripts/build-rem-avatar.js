#!/usr/bin/env node
/**
 * Packs the Live2D avatar of Rem Live (Mao, from the mockup) into the app.
 * The Season-2 WebView may not fetch files, so React Native hands these to
 * the room (TMSBridge.remCall('avatar', [REM_AVATAR])) the first time it opens.
 *
 *   npm run build:rem-avatar  ->  src/season2/rem/remAvatar.ts
 */
const fs = require('fs');
const path = require('path');

const DIR = path.resolve(__dirname, '../../mockups/season2/rem-live/models/Mao');
const OUT = path.resolve(__dirname, '../src/season2/rem/remAvatar.ts');
const SKIP = /\.cdi3\.json$/; // display names for editors — the runtime does without

const files = {};
(function walk(dir) {
  for (const f of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (!SKIP.test(f)) files[path.relative(DIR, p).split(path.sep).join('/')] = fs.readFileSync(p).toString('base64');
  }
})(DIR);
if (!files['Mao.model3.json']) throw new Error('Mao.model3.json fehlt in ' + DIR);
// The settings must not point at the file we left out.
const settings = JSON.parse(Buffer.from(files['Mao.model3.json'], 'base64').toString('utf8'));
delete settings.FileReferences.DisplayInfo;
files['Mao.model3.json'] = Buffer.from(JSON.stringify(settings)).toString('base64');

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, `/**
 * GENERATED — do not edit. Source: mockups/season2/rem-live/models/Mao
 * Rebuild: npm run build:rem-avatar
 * Live2D sample model "Mao" (Live2D Free Material License).
 */
export const REM_AVATAR: Record<string, string> = ${JSON.stringify(files)};
`);
const kb = Object.values(files).reduce((a, b) => a + b.length, 0) / 1024;
console.log(`built ${path.relative(process.cwd(), OUT)} (${Object.keys(files).length} Dateien, ${kb.toFixed(0)} KB)`);
