import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { handleApi } from '../app.js';
import { liveTask } from '../lib/live-tasks.js';

function request(url) {
  const req = Object.assign(new EventEmitter(), { url, headers: {host: 'example.vercel.app'} });
  const res = Object.assign(new EventEmitter(), {
    body: '', headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(code, headers) { this.code = code; Object.assign(this.headers, headers); return this; },
    write(text) { this.body += text; },
    end(text = '') { this.write(text); this.writableEnded = true; this.emit('finish'); },
  });
  const { pathname, searchParams } = new URL(url, 'http://localhost');
  return { req, res, done: handleApi(req, res, pathname, searchParams) };
}

test('o serviço Node atende o placar sem expor o controle local de TV', async () => {
  for (const [url, code] of [
    ['/healthz', 200], ['/api/heat?id=x', 400],
    ['/api/tvs', 404], ['/api/tv-qr.svg?language=pt', 200],
  ]) {
    const { res, done } = request(url);
    await done;
    assert.equal(res.code, code);
    if (url.includes('tv-qr')) assert.match(res.body, /<svg/);
  }
});

test('a função compartilha consultas, encerra o SSE antes do limite e retoma sem consultar em repouso', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'setInterval', 'Date'], now: 1797707110000});
  const urls = [];
  const html = '<script>packageBuildVersion="build-1"</script><h1>Pipe</h1>' +
    '<div class="post-event-watch-nav--event"><a href="?statEventId=5116">CT</a></div>';
  const heat = '<section class="hot-heat hot-heat--heat-id-22 hot-heat--heat-status-active">' +
    '<div class="hot-heat__athletes"><div class="hot-heat-athlete" data-athlete-id="912"></div></div>' +
    '<div class="wave-scroller-wrap"><div class="wave-item"><div class="wave" data-wave-id="99"></div></div></div></section>';
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url);
    if (url.includes('youtube.com')) return new Response('');
    if (url.endsWith('.com/')) return new Response('<a href="/events/2026/ct/446/">Pipe</a>');
    if (url.includes('wave-judges-scores')) return Response.json({content:
      '<div class="judge-score"><div class="judge-score-point">8</div></div>'.repeat(5)});
    if (url.includes('HeatDetailsPopup')) return Response.json({content: heat});
    if (!url.includes('trigger=')) return new Response(html);
    return Response.json({
      postInsertReplace: {
        'current-heats': { html: heat },
        'round-nav': { html: '<div class="post-event-watch-round-nav__item selected"><a href="?roundId=45">Bracket</a></div>' },
      },
      multiReplace: [{selector: '.post-event-watch-heat-grid', html: '<div data-heat-id="22">' + heat + '</div>'}],
    });
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const first = request('/api/stream');
  const second = request('/api/stream');
  await flush();
  assert.equal(urls.filter(url => url.includes('trigger=live')).length, 1);
  assert.equal(urls.filter(url => url.includes('trigger=round')).length, 0);
  for (const client of [first, second]) {
    assert.match(client.res.body, /event: state/);
    assert.match(client.res.body, /event: next-call/);
    assert.match(client.res.body, /event: judges/);
    assert.match(client.res.body, /"localTv":false/);
  }
  first.req.emit('error', new Error('aborted'));
  await first.done;
  t.mock.timers.tick(3000);
  await flush();
  assert.ok(urls.some(url => url.includes('HeatDetailsPopup')));
  assert.equal(urls.filter(url => url.includes('wave-judges-scores')).length, 1);
  t.mock.timers.tick(270000);
  assert.equal(second.res.writableEnded, true);
  await second.done;
  await flush();
  const count = urls.length;
  t.mock.timers.tick(600_000);
  await flush();
  assert.equal(urls.length, count);
  const again = request('/api/stream');
  await flush();
  assert.match(again.res.body, /"id":"22"/);
  assert.ok(urls.length > count);
  again.res.emit('close');
  await again.done;
});

test('uma consulta em andamento é compartilhada e o prazo conta desde a resposta', async t => {
  t.mock.timers.enable({apis: ['Date']});
  let runs = 0;
  const task = liveTask(async () => { runs++; }, 3000);
  await Promise.all([task(), task()]);
  t.mock.timers.tick(2999);
  await task();
  assert.equal(runs, 1);
  t.mock.timers.tick(1);
  await task();
  assert.equal(runs, 2);
});
