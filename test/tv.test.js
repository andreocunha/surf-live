import test from 'node:test';
import assert from 'node:assert/strict';
import { discover, launchBrowser, localRequest, tvService } from '../lib/tv.js';

const networks = [{ address: '192.168.1.30', netmask: '255.255.255.0' }];
const localAddress = networks[0].address;

test('busca apenas os aparelhos que responderam na rede local e elimina duplicatas', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    return Response.json({ device: { name: 'TV da sala', duid: 'tv-1',
      type: url.includes('.14:') ? 'Speaker' : 'Samsung SmartTV', TokenAuthSupport: 'true' } });
  });
  const devices = await discover(networks, async () =>
    ['192.168.1.12', '192.168.1.13', '192.168.1.14', '192.168.3.11', '127.0.0.1', localAddress]);
  assert.equal(calls.length, 3);
  assert.equal(devices.length, 1);
  assert.equal(devices[0].name, 'TV da sala');
  assert.equal(devices[0].secure, true);
  assert.equal(devices[0].localAddress, localAddress);
});

test('distingue rede bloqueada e lista vazia', async () => {
  await assert.rejects(discover(networks, async () => { throw new Error('EPERM'); }), /indisponível/);
  assert.deepEqual(await discover(networks, async () => []), []);
});

test('o controle de TV só aceita POST da própria origem na rede local', () => {
  const req = { method:'POST', headers: { host:'localhost:3456', origin:'http://localhost:3456', 'x-surf-tv':'1' },
    socket: { remoteAddress:'::1' } };
  assert.ok(localRequest(req, networks));
  assert.ok(!localRequest({ ...req, method:'GET' }, networks));
  assert.ok(!localRequest({ ...req, headers: { ...req.headers, origin:'https://example.org' } }, networks));
  assert.ok(!localRequest({ ...req, socket: { remoteAddress:'192.168.2.2' } }, networks));
  req.headers.host = localAddress + ':3456';
  req.headers.origin = 'http://' + req.headers.host;
  req.socket.remoteAddress = '::ffff:192.168.1.12';
  assert.ok(localRequest(req, networks));
});

test('envia só o modo TV no idioma certo a aparelhos descobertos', async () => {
  const sent = [];
  const service = tvService(3456, async () => [{ id:'abc', name:'TV', localAddress, ip:'192.168.1.12' }],
    async (_, url) => sent.push(url));
  assert.deepEqual(await service.list(), [{ id:'abc', name:'TV' }]);
  await assert.rejects(service.open('192.168.1.20', 'pt'));
  await service.open('abc', 'en');
  await service.open('abc', 'outro');
  assert.deepEqual(sent, ['http://192.168.1.30:3456/tv?language=en', 'http://192.168.1.30:3456/tv?language=pt']);
});

function mockTv() {
  const frames = [];
  return { frames, close() {}, send(data) { frames.push(JSON.parse(data)); },
    emit(event) { this.onmessage({ data: JSON.stringify({ event }) }); } };
}

test('só pede para abrir o navegador depois do aceite da Samsung', async () => {
  const tv = mockTv();
  const url = 'http://192.168.1.30:3456/tv?language=pt';
  const done = launchBrowser(tv, url, new AbortController().signal);
  tv.emit('ms.channel.clientConnect');
  assert.equal(tv.frames.length, 0);
  tv.emit('ms.channel.connect');
  tv.emit('ms.channel.connect');
  await done;
  assert.equal(tv.frames.length, 1);
  assert.deepEqual(tv.frames[0].params.data, { appId:'org.tizen.browser', action_type:'NATIVE_LAUNCH', metaTag:url });
});

test('recusa ou fechamento do seletor cancela a conexão', async () => {
  for (const denied of [true, false]) {
    const tv = mockTv();
    const controller = new AbortController();
    const done = launchBrowser(tv, 'http://example.org', controller.signal);
    if (denied) tv.emit('ms.channel.unauthorized');
    else controller.abort();
    await assert.rejects(done, denied ? /recusou/ : /cancelada/);
    assert.equal(tv.frames.length, 0);
  }
});

test('Ver na TV abre o AirPlay no clique e usa as opções do app quando necessário', async () => {
  const { openTvPicker } = await import('../public/tv.js');
  const actions = [];
  const fallback = () => actions.push('opções');
  const safariVideo = {
    webkitShowPlaybackTargetPicker() {
      assert.equal(this, safariVideo);
      actions.push('AirPlay');
    },
  };
  openTvPicker(safariVideo, fallback);
  assert.deepEqual(actions, ['AirPlay']);
  openTvPicker(null, fallback);
  openTvPicker({}, fallback);
  openTvPicker({ webkitShowPlaybackTargetPicker() { throw new Error('indisponível'); } }, fallback);
  assert.deepEqual(actions, ['AirPlay', 'opções', 'opções', 'opções']);
});
