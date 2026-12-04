import { test } from 'node:test';
import assert from 'node:assert/strict';
import { speakable, langOf, verbatimSlice, SentenceStream } from './text';

test('speakable: Links werden nie gesprochen, aber gesammelt', () => {
  const r = speakable('Hier: https://a.de/x?y=1 und [Doku](https://b.de) sowie www.c.de.');
  assert.ok(!/https?:|www\.|\]|\(|\)/.test(r.speech), r.speech);
  assert.match(r.speech, /Doku/);
  assert.deepEqual(r.urls, ['https://a.de/x?y=1', 'https://b.de', 'www.c.de']);
});

test('speakable: Markdown verschwindet aus dem Gesprochenen', () => {
  const r = speakable('# Titel\n**Fett** und `code`\n- Punkt eins\n2. Punkt zwei');
  assert.equal(r.speech, 'Titel Fett und code Punkt eins Punkt zwei');
  assert.deepEqual(r.urls, []);
});

test('langOf: Russisch nur, wenn der Satz überwiegend kyrillisch ist', () => {
  assert.equal(langOf('Привет!'), 'russian');
  assert.equal(langOf('Молодец, очень хорошо.'), 'russian');
  assert.equal(langOf('Sag mal Привет zu mir.'), 'german');
  assert.equal(langOf('Fünf Terminals laufen.'), 'german');
});

test('verbatimSlice: ab dem Startwort, Originalschreibung bleibt', () => {
  assert.equal(verbatimSlice('Schick an Game Build: Mach den Shader schneller, bitte.', 'mach'), 'Mach den Shader schneller, bitte.');
  assert.equal(verbatimSlice('schick an game build mach den shader schneller', 'mach den'), 'mach den shader schneller');
});

test('verbatimSlice: unklares Startwort gibt nichts zurück', () => {
  assert.equal(verbatimSlice('sag ihm er soll den test fixen und den build', 'den'), null, 'doppelt');
  assert.equal(verbatimSlice('schick an game build mach schneller', 'bitte'), null, 'fehlt');
  assert.equal(verbatimSlice('schick an game build', ''), null, 'leer');
});

test('SentenceStream: fertige Sätze sofort, Rest beim Schluss', () => {
  const s = new SentenceStream();
  assert.deepEqual(s.push('Hallo. Wie'), ['Hallo.']);
  assert.deepEqual(s.push(" geht's?"), []);
  assert.deepEqual(s.flush(), ["Wie geht's?"]);
  assert.deepEqual(s.flush(), []);
});

test('SentenceStream: Abkürzungen und Zahlen beenden keinen Satz', () => {
  const s = new SentenceStream();
  assert.deepEqual(s.push('Das ist z. B. am 3. Dezember fertig. Gut'), ['Das ist z. B. am 3. Dezember fertig.']);
});

test('SentenceStream: Sprachwechsel bleibt getrennt', () => {
  const s = new SentenceStream();
  assert.deepEqual(s.push('Привет! Da bist du ja! '), ['Привет!', 'Da bist du ja!']);
});

test('speakable: Emojis werden nicht gesprochen', () => {
  assert.equal(speakable('Das ist gar nicht so schwer, oder? 😊✨').speech, 'Das ist gar nicht so schwer, oder?');
});

test('langRuns: russische Wörter im deutschen Satz werden russisch gesprochen', async () => {
  const { langRuns } = await import('./text');
  assert.deepEqual(langRuns('Спасибо — das heißt danke.'), [{ text: 'Спасибо —', lang: 'russian' }, { text: 'das heißt danke.', lang: 'german' }]);
  assert.deepEqual(langRuns('Sag mal Привет zu mir.'), [{ text: 'Sag mal', lang: 'german' }, { text: 'Привет', lang: 'russian' }, { text: 'zu mir.', lang: 'german' }]);
  assert.deepEqual(langRuns('Fünf Terminals laufen.'), [{ text: 'Fünf Terminals laufen.', lang: 'german' }]);
  assert.deepEqual(langRuns('Молодец, очень хорошо!'), [{ text: 'Молодец, очень хорошо!', lang: 'russian' }]);
});
