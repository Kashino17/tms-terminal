import { test } from 'node:test';
import assert from 'node:assert/strict';
import { streamChat, pickModel, LlmOffline, type ChatMsg } from './llm';

function sse(chunks: object[]): typeof fetch {
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return (async (_url: unknown, init?: RequestInit) => {
    (sse as unknown as { last?: RequestInit }).last = init;
    // Deliver in odd-sized pieces: lines must survive being split anywhere.
    const enc = new TextEncoder().encode(body);
    const stream = new ReadableStream({ start(ctl) { for (let i = 0; i < enc.length; i += 37) ctl.enqueue(enc.slice(i, i + 37)); ctl.close(); } });
    return new Response(stream, { status: 200 });
  }) as typeof fetch;
}
const delta = (d: object) => ({ choices: [{ index: 0, delta: d }] });
const req = (): { model: string; messages: ChatMsg[]; tools: []; signal: AbortSignal } =>
  ({ model: 'm', messages: [{ role: 'user', content: 'hi' }], tools: [], signal: new AbortController().signal });

async function collect(it: AsyncIterable<unknown>): Promise<unknown[]> { const out = []; for await (const x of it) out.push(x); return out; }

test('streamChat: Text kommt Stück für Stück, Denken wird verschluckt', async () => {
  const f = sse([delta({ reasoning_content: 'hmm' }), delta({ content: 'Hal' }), delta({ content: '<think>x</think>lo!' })]);
  const out = await collect(streamChat(req(), f));
  assert.deepEqual(out, [{ type: 'text', delta: 'Hal' }, { type: 'text', delta: 'lo!' }]);
});

test('streamChat: zerstückelte Werkzeug-Aufrufe werden zusammengesetzt', async () => {
  const f = sse([
    delta({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'recap', arguments: '' } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: '{"termi' } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: 'nal":"P"}' } }] }),
    delta({ tool_calls: [{ index: 1, id: 'c2', type: 'function', function: { name: 'terminals', arguments: '{}' } }] }),
  ]);
  const out = await collect(streamChat(req(), f));
  assert.deepEqual(out, [{ type: 'tools', calls: [{ id: 'c1', name: 'recap', args: '{"terminal":"P"}' }, { id: 'c2', name: 'terminals', args: '{}' }] }]);
});

test('streamChat: Denken ist abgeschaltet und es wird gestreamt', async () => {
  const f = sse([delta({ content: 'x' })]);
  await collect(streamChat(req(), f));
  const body = JSON.parse(String((sse as unknown as { last: RequestInit }).last.body));
  assert.equal(body.stream, true);
  assert.equal(body.reasoning_effort, 'none');
});

test('streamChat: LM Studio aus → LlmOffline', async () => {
  const f = (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }) as typeof fetch;
  await assert.rejects(collect(streamChat(req(), f)), LlmOffline);
});

test('pickModel: Qwen4 zuerst, dann Qwen3.6, sonst das erste Sprachmodell', async () => {
  const list = (ids: string[]) => (async () => new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }))) as typeof fetch;
  assert.equal(await pickModel(list(['qwen/qwen3.6-35b-a3b', 'qwen/qwen4-35b-a3b'])), 'qwen/qwen4-35b-a3b');
  assert.equal(await pickModel(list(['text-embedding-nomic', 'qwen/qwen3.6-35b-a3b'])), 'qwen/qwen3.6-35b-a3b');
  assert.equal(await pickModel(list(['text-embedding-nomic', 'x/llama'])), 'x/llama');
  assert.equal(await pickModel(list([])), null);
  assert.equal(await pickModel((async () => { throw new TypeError('fetch failed'); }) as typeof fetch), null);
});

test('spokeToSomeoneElse: „ja“ → fremd, alles andere / Fehler / zu langsam → nicht fremd', async () => {
  const { spokeToSomeoneElse } = await import('./llm');
  const answer = (content: string) => (async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }))) as unknown as typeof fetch;
  assert.equal(await spokeToSomeoneElse('m', '', 'Ja Mama', 1500, answer('ja')), true);
  assert.equal(await spokeToSomeoneElse('m', '', 'Was läuft?', 1500, answer('nein')), false);
  assert.equal(await spokeToSomeoneElse('m', '', 'x', 1500, (async () => { throw new Error('offline'); }) as unknown as typeof fetch), false);
  const slow = ((_u: string, init: { signal: AbortSignal }) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))))) as unknown as typeof fetch;
  assert.equal(await spokeToSomeoneElse('m', '', 'x', 50, slow), false);
});

test('backchannelKind: kennt nur die Einwurf-Arten, sonst / Fehler / zu langsam → none', async () => {
  const { backchannelKind } = await import('./llm');
  const answer = (content: string) => (async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }))) as unknown as typeof fetch;
  assert.equal(await backchannelKind('m', '', 'und dann ist der Server einfach abgestürzt', 700, answer('oh_no')), 'oh_no');
  assert.equal(await backchannelKind('m', '', 'x', 700, answer(' Laugh.')), 'laugh');
  assert.equal(await backchannelKind('m', '', 'x', 700, answer('moan')), 'none');
  assert.equal(await backchannelKind('m', '', 'x', 700, (async () => { throw new Error('offline'); }) as unknown as typeof fetch), 'none');
  const slow = ((_u: string, init: { signal: AbortSignal }) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))))) as unknown as typeof fetch;
  assert.equal(await backchannelKind('m', '', 'x', 50, slow), 'none');
});
