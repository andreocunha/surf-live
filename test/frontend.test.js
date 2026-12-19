import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { parseBoard, createReader } from '../frontend/data.js';

const eventUrl = 'https://www.worldsurfleague.com/posts/557335/lexus-pipe-masters';
const page = (lang, score = '…') => `
<h1>Lexus Pipe Masters</h1>
<div data-embed-url="/videoembed?isLive=1&contentId=557335&language=${lang}&providerCode=aws&providerVideoId=${lang === 'pt' ? 31 : 32}"></div>
<div class="post-event-watch-nav--event">
  <div class="post-event-watch-round-nav__item"><a href="?roundId=44&statEventId=12">Men's Heats</a></div>
  <div class="post-event-watch-round-nav__item selected"><a href="?roundId=44&statEventId=13">Women's Heats</a></div>
</div>
<div class="post-event-watch-round-nav__item selected">
  <a href="?roundId=44&statEventId=13"><span class="round-name">Bracket</span></a>
</div>
<div class="post-event-watch-heat-grid" data-event-id="13">
  <div data-heat-id="76"><div class="hot-heat hot-heat--heat-id-76"></div></div>
</div>
<div class="post-event-watch-current-heats"><div class="hot-heat hot-heat--heat-id-76 hot-heat--heat-status-active">
  <div class="hot-heat__athletes"><div class="hot-heat-athlete" data-athlete-id="8"></div></div>
  <div class="wave-scroller-wrap"><div class="wave-item"><span class="wave-number">1</span>
    <div class="wave" data-tooltip="/wave-judges-scores?waveId=77"><span class="wave-score">${score}</span></div>
  </div></div>
</div></div>`;

test('a publicação usa apenas a pasta estática e mantém o modo TV', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url)));
  assert.equal(config.outputDirectory, 'dist');
  assert.equal(config.functions, undefined);
  assert.deepEqual(config.rewrites, [{source:'/tv', destination:'/index.html'}]);
  assert.equal(existsSync(new URL('../api', import.meta.url)), false);
});

test('a página separa categoria, rodada e bateria ativa quando o link da categoria inclui roundId', () => {
  const board = parseBoard(page('pt'), '557335', 'pt');
  assert.equal(board.videoId, '31');
  assert.equal(board.eventId, '13');
  assert.equal(board.roundId, '44');
  assert.deepEqual(board.rounds.map(r => r.name), ['Bracket']);
  assert.equal(board.live.length, 1);
  assert.equal(board.heats[0].eventId, '13');
  assert.equal(board.live[0].athletes[0].waves[0].id, '77');
});

test('a versão estática lê as duas transmissões, notas e chamada com GET simples e evita consultas repetidas', async t => {
  const events = [], urls = [];
  const abort = new AbortController();
  let score = '…';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const u = new URL(url);
    urls.push(u);
    assert.equal(u.origin, 'https://www.worldsurfleague.com');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.headers, undefined);
    assert.equal(options.method ?? 'GET', 'GET');
    if (u.pathname === '/') return new Response('<article><a href="/events/2026/ct/446/lexus-pipe-masters/main">Pipe</a><div data-countdown-id="1" data-countdown-time="1797707110">Next Call</div></article>');
    if (u.pathname === '/wave-judges-scores') {
      return Response.json({content:'<div class="judge-score"><span class="judge-score-point">8</span></div>'.repeat(5)});
    }
    return new Response(page(u.searchParams.get('language'), score));
  });
  const reader = createReader({eventUrl, video:{}}, (type,data) => events.push({type,data:structuredClone(data)}), abort.signal);
  await reader.scoreboard();
  await reader.english();
  await reader.nextCall();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.find(e=>e.type === 'judges').data.judges.length, 5);
  assert.equal(events.find(e=>e.type === 'nextCall').data.nextCall.eventKey, 'lexus-pipe-masters');
  const count = urls.length;
  reader.votes();
  await reader.select({eventId:'13', roundId:'44'});
  assert.equal(urls.length, count);
  score = '8.00';
  await reader.scoreboard();
  score = '…';
  await reader.scoreboard();
  const state = events.filter(e=>e.type === 'state').at(-1).data;
  assert.deepEqual(state.wslVideo, {pt:'31', en:'32'});
  assert.equal(state.live[0].athletes[0].waves[0].score, 8);
  assert.equal(events.filter(e=>e.type === 'waves').length, 1);
  abort.abort();
  reader.votes();
  assert.equal(urls.length, count + 2);
});
