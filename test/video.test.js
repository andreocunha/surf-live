import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEventPage } from '../lib/parse.js';
import { videoSource, streamUrl, playWsl } from '../public/video.js';

const event = { url: 'https://www.worldsurfleague.com/posts/557335/its-on-day-2-of-the-lexus-pipe-masters' };
const params = new URLSearchParams();
const html = ['pt', 'en'].map((lang, i) =>
  `<div data-embed-url="/videoembed?contentId=557335&amp;isLive=1&amp;language=${lang}&amp;providerCode=aws&amp;providerVideoId=${360001-i}"></div>`
).join('');

test('seleciona o player ao vivo do post e do idioma corretos', () => {
  assert.equal(parseEventPage(html, '557335', 'pt').videoId, '360001');
  assert.equal(parseEventPage(html, '557335', 'en').videoId, '360000');
  assert.equal(parseEventPage(html, '12345', 'pt').videoId, null);
  assert.equal(parseEventPage(html.replace('isLive=1', 'isLive=0'), '557335', 'pt').videoId, null);
});

test('IDs do Pipe Masters só se aplicam ao post original no servidor antigo', () => {
  assert.equal(videoSource({event}, 'pt', params).wsl, '360001');
  assert.equal(videoSource({event}, 'en', params).wsl, '360000');
  assert.ok(!videoSource({event: {url: event.url.replace('557335', '557336')}}, 'pt', params).wsl);
  assert.equal(videoSource({event, wslVideo: {pt:null}}, 'pt', params).wsl, null);
});

test('prefere o ID publicado pela WSL e preserva a escolha explícita do YouTube', () => {
  const state = { event, wslVideo: {pt:'123'}, video:{pt:{id:'aaa', live:true, matchesEvent:false}} };
  assert.equal(videoSource(state, 'pt', params).wsl, '123');
  assert.equal(videoSource(state, 'pt', params).youtube, null);
  assert.equal(videoSource(state, 'pt', new URLSearchParams('yt_pt=abc')).wsl, null);
  state.video.pt.matchesEvent=true;
  assert.equal(videoSource(state, 'pt', params).youtube, 'aaa');
  state.video.pt.live=null;
  assert.equal(videoSource(state, 'pt', params).wsl, null);
});

test('resolve apenas a playlist HTTPS do canal solicitado e mantém os parâmetros', async t => {
  const src='https://example.org/index.m3u8?x=1';
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.hostname,'api.worldsurfleague.com');
    return Response.json({ videoPublishPoints: { aws: { 123:src, 124:'http://example.org/index.m3u8' } } });
  });
  assert.equal(await streamUrl('123'), src);
  await assert.rejects(streamUrl('124'));
  await assert.rejects(streamUrl('125'));
});

test('trocar idioma cancela o pedido anterior sem mostrar erro no player novo', async t => {
  let signal;
  t.mock.method(globalThis, 'fetch', (_, opts) => {
    signal=opts.signal;
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)));
  });
  const video=Object.assign(new EventTarget(), {pause(){},removeAttribute(){},load(){}});
  let failed=false;
  const stop=playWsl(video, '123', assert.fail, ()=>{failed=true;});
  stop();
  video.dispatchEvent(new Event('error'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(signal.aborted);
  assert.equal(failed,false);
});

test('desliga intervalos HLS externos e pede segmentos sem cache, preservando o cancelamento', async () => {
  const { playbackOptions } = await import('../public/video.js');
  const options = playbackOptions();
  assert.equal(options.interstitialsController, null);
  assert.equal(options.enableInterstitialPlayback, false);
  assert.equal(options.progressive, true);
  const controller = new AbortController();
  const req = options.fetchSetup({ url: 'https://example.org/seg.ts' },
    { signal: controller.signal, headers: {Range: 'bytes=20-50'} });
  assert.equal(req.cache, 'no-store');
  assert.equal(req.headers.get('range'), 'bytes=20-50');
  controller.abort();
  assert.ok(req.signal.aborted);
  assert.ok(options.backBufferLength <= 30);
});

test('replay respeita a janela disponível e permite voltar ao vivo', async () => {
  const { replayTarget } = await import('../public/video.js');
  const video = {currentTime: 95, seekable: {length:1, start:()=>75, end:()=>100}};
  assert.equal(replayTarget(video), 80);
  video.currentTime = 80;
  assert.equal(replayTarget(video), 75);
  assert.equal(replayTarget(video, true), 98);
  video.seekable.length = 0;
  assert.equal(replayTarget(video), null);
  assert.equal(replayTarget(video, true), null);
});

test('sair do vídeo nativo encerra a reprodução e descarta a fonte', async t => {
  const src = 'https://example.org/stream.m3u8';
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    assert.equal(opts.cache, 'no-store');
    return Response.json({videoPublishPoints: {aws:{123:src}}});
  });
  const actions = [];
  const video = Object.assign(new EventTarget(), {
    canPlayType: () => 'probably', webkitShowPlaybackTargetPicker() {},
    async play() { actions.push('play'); }, pause() { actions.push('pause'); },
    removeAttribute(name) { delete this[name]; }, load() { actions.push('load'); },
  });
  const stop = playWsl(video, '123', () => actions.push('ready'), assert.fail);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(video.src, src);
  video.dispatchEvent(new Event('loadeddata'));
  stop();
  assert.equal(video.src, undefined);
  assert.deepEqual(actions, ['play','ready','pause','load']);
});

test('mantém limites para sessões longas e suspende novos segmentos na pausa', async () => {
  const { playbackOptions, bindBuffering } = await import('../public/video.js');
  const config = playbackOptions();
  assert.ok(config.backBufferLength >= 15 && config.backBufferLength < 30);
  assert.ok(config.maxBufferLength <= config.maxMaxBufferLength);
  assert.ok(config.maxMaxBufferLength < 30 && config.frontBufferFlushThreshold < 30);
  assert.ok(config.maxBufferSize <= 16000000);
  const video = new EventTarget();
  const actions = [];
  const hls = {pauseBuffering:()=>actions.push('pause'), resumeBuffering:()=>actions.push('resume')};
  const controller = new AbortController();
  bindBuffering(video, hls, controller.signal);
  video.dispatchEvent(new Event('pause'));
  video.dispatchEvent(new Event('play'));
  controller.abort();
  video.dispatchEvent(new Event('pause'));
  assert.deepEqual(actions, ['pause', 'resume']);
});

test('bloqueio de áudio pede um toque no mesmo player sem trocar de sinal', async t => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({videoPublishPoints: {aws:{123:'https://example.org/stream.m3u8'}}}));
  let blocked = 0;
  const video = Object.assign(new EventTarget(), {
    muted: false, canPlayType: () => 'probably', webkitShowPlaybackTargetPicker() {},
    async play() { throw new DOMException('Gesture required', 'NotAllowedError'); },
    pause() {}, removeAttribute() {}, load() {},
  });
  const stop = playWsl(video, '123', assert.fail, assert.fail, null, () => blocked++);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(blocked, 1);
  assert.equal(video.muted, false);
  assert.equal(video.src, 'https://example.org/stream.m3u8');
  stop();
});
