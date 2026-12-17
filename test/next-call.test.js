import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNextCall } from '../lib/next-call.js';
import { countdownParts } from '../public/next-call.js';

const eventUrl = 'https://www.worldsurfleague.com/posts/557335/its-on-day-2-of-the-lexus-pipe-masters';
const at = Date.parse('2026-12-16T07:30:00-10:00');
const now = at - 8563000;
function card(slug, target, label = 'Next Call') {
  return '<article><a href="/events/2026/ct/446/' + slug + '/main">' + slug + '</a>' +
    '<div data-countdown-id="call" data-countdown-time="' + target + '" data-countdown-seconds="8563">' +
    '<span class="clock-label">' + label + '</span></div></article>';
}

test('seleciona a próxima chamada do evento e usa o instante oficial no Havaí', () => {
  const html = card('philippines-pro', (at + 3600000) / 1000) + card('lexus-pipe-masters', at / 1000);
  assert.equal(parseNextCall(html, eventUrl, now).at, '2026-12-16T17:30:00.000Z');
  assert.equal(parseNextCall(html, eventUrl, now).eventKey, 'lexus-pipe-masters');
  assert.deepEqual(countdownParts(parseNextCall(html, eventUrl, now).at, now),
    {hours:'02',minutes:'22',seconds:'43',reached:false});
});

test('uma nova chamada substitui o destino e pode aumentar a contagem', () => {
  const old = parseNextCall(card('lexus-pipe-masters', at / 1000), eventUrl, now);
  const updated = parseNextCall(card('lexus-pipe-masters', (at + 3600000) / 1000), eventUrl, now);
  assert.equal(countdownParts(old.at, now).hours, '02');
  assert.equal(countdownParts(updated.at, now).hours, '03');
});

test('não confunde início de etapa nem chamada de outro evento', () => {
  assert.equal(parseNextCall(card('philippines-pro', at / 1000), eventUrl, now), null);
  assert.equal(parseNextCall(card('lexus-pipe-masters', at / 1000, 'Event starts'), eventUrl, now), null);
  assert.equal(parseNextCall('<html>Service unavailable</html>', eventUrl, now), null);
});

test('horário em milissegundos e segundos restantes respeitam o relógio da fonte', () => {
  assert.equal(parseNextCall(card('lexus-pipe-masters', at), eventUrl, now).at, new Date(at).toISOString());
  assert.equal(parseNextCall(card('lexus-pipe-masters', ''), eventUrl, now).at, new Date(at).toISOString());
});

test('ao chegar ao horário não conta abaixo de zero nem deduz que começou o evento', () => {
  assert.deepEqual(countdownParts(new Date(at).toISOString(), at + 60000),
    {hours:'00',minutes:'00',seconds:'00',reached:true});
  assert.equal(countdownParts('invalid', now), null);
});
