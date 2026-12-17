import { load } from 'cheerio';

function eventKey(href) {
  try {
    const url = new URL(href, 'https://www.worldsurfleague.com');
    if (url.hostname !== 'www.worldsurfleague.com') return null;
    return url.pathname.match(/^\/events\/\d{4}\/[^/]+\/\d+\/([^/]+)/)?.[1] || null;
  } catch { return null; }
}

function destination(value) {
  if (!value) return null;
  const n = Number(value);
  const time = /^\d{10}$/.test(value) ? n * 1000 : /^\d{13}$/.test(value) ? n
    : /(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : null;
}

// These attributes are read by WSL.lib.Countdowns on the official site.
// Scope each clock to one event so another event's start time is never shown.
export function parseNextCall(html, eventUrl, sourceTime = Date.now()) {
  const $ = load(html);
  const path = new URL(eventUrl).pathname;
  for (const el of $('div[data-countdown-id]')) {
    const clock = $(el);
    let card = clock;
    for (let depth = 0; depth < 9 && card.length && !card.is('body, html'); depth++, card = card.parent()) {
      const keys = [...new Set(card.find('a[href]').toArray().map(a => eventKey($(a).attr('href'))).filter(Boolean))];
      if (keys.length > 1) break;
      if (keys.length !== 1 || !path.includes('/' + keys[0]) && !path.endsWith('-' + keys[0])) continue;
      // A countdown to the event opening is different from the next call.
      if (!/next\s+call/i.test(card.text())) continue;
      const absolute = destination(clock.attr('data-countdown-time'));
      const secondsText = clock.attr('data-countdown-seconds');
      const seconds = /^\d+$/.test(secondsText || '') ? Number(secondsText) : NaN;
      const at = absolute ?? (Number.isFinite(seconds) ? sourceTime + seconds * 1000 : null);
      if (at == null) continue;
      const href = card.find('a[href]').toArray().map(a => $(a).attr('href')).find(h => eventKey(h) === keys[0]);
      return { at: new Date(at).toISOString(), eventKey: keys[0],
        source: new URL(href, 'https://www.worldsurfleague.com').href };
    }
  }
  return null;
}
