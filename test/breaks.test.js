import { test } from 'node:test';
import assert from 'node:assert/strict';
import { breakState, monitorPlaylist } from '../public/breaks.js';

const fragment = '#EXTINF:6,\nwave.ts\n';

test('só troca de sinal com marcador explícito de intervalo', () => {
  assert.equal(breakState('#EXT-X-DISCONTINUITY\n' + fragment), null);
  assert.equal(breakState('#EXT-X-CUE-OUT:30\r\n' + fragment), true);
  assert.equal(breakState('#EXT-X-CUE-OUT-CONT:6/30\n' + fragment), true);
  assert.equal(breakState('#EXT-X-DATERANGE:ID="1",SCTE35-OUT=0xFF\n' + fragment), true);
  assert.equal(breakState('#EXT-X-DATERANGE:ID="1",SCTE35-IN=0xFF\n' + fragment.repeat(3)), false);
});

test('só volta após ter imagem suficiente depois do comercial', () => {
  const end = '#EXT-X-CUE-OUT:30\n' + fragment + '#EXT-X-CUE-IN\n';
  assert.equal(breakState(end + fragment), null);
  assert.equal(breakState(end + fragment.repeat(3)), false);
  assert.equal(breakState(end + fragment.repeat(3) + '#EXT-X-CUE-OUT\n'), true);
});

test('acompanha o texto do sinal PT sem baixar vídeo e para ao desligar', async t => {
  const url = 'https://example.org/pt.m3u8';
  let aborted = false;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    calls.push([input, options.cache]);
    options.signal.addEventListener('abort', () => { aborted = true; });
    return new Response('#EXTM3U\n#EXT-X-CUE-IN\n' + fragment.repeat(3));
  });
  const reports = [];
  const stop = monitorPlaylist(url, (active, source) => reports.push([active, source]));
  await new Promise(resolve => setImmediate(resolve));
  stop();
  assert.deepEqual(calls, [[url, 'no-store']]);
  assert.deepEqual(reports, [[false, url]]);
  assert.ok(aborted);
});
