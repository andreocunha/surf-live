// Converts the WSL site's HTML/JSON into plain data structures.
import * as cheerio from 'cheerio';

const num = (s) => {
  const n = parseFloat(String(s ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
const txt = ($el) => $el.first().text().replace(/\s+/g, ' ').trim();
const dash = (s) => (/^[–—-]+$/.test(s) ? '' : s);

function classValue($el, prefix) {
  const cls = ($el.attr('class') || '').split(/\s+/).find((c) => c.startsWith(prefix));
  return cls ? cls.slice(prefix.length) : null;
}

function bgUrl($el) {
  return ($el.attr('style') || '').match(/url\(['"]?([^'")]+)['"]?\)/)?.[1] || null;
}

function waveIdFrom($wave) {
  const id = $wave.attr('data-wave-id') || $wave.find('[data-wave-id]').first().attr('data-wave-id');
  if (/^\d+$/.test(id)) return id;
  const $link = $wave.find('[data-tooltip*="waveId="], [href*="waveId="]').first();
  return [$wave.attr('data-tooltip'), $wave.attr('href'), $link.attr('data-tooltip'), $link.attr('href')]
    .join(' ').match(/waveId=(\d+)/)?.[1] || null;
}

function idFromHref(href, key) {
  return (href || '').match(new RegExp(`[?&]${key}=(\\d+)`))?.[1] || null;
}

// ---------- heat (.hot-heat block) ----------
export function parseHeat($, el, ctx = {}) {
  const $h = $(el);
  const id = classValue($h, 'hot-heat--heat-id-');
  const status = classValue($h, 'hot-heat--heat-status-'); // active | over | upcoming | ...
  const name = txt($h.find('.heat-name')) || ctx.name || null;

  const athletes = [];
  $h.find('.hot-heat__athletes > .hot-heat-athlete').each((_, a) => {
    const $a = $(a);
    const $photo = $a.find('.headshot-image').first();
    athletes.push({
      id: $a.attr('data-athlete-id') || classValue($a, 'hot-heat-athlete--athlete-id-'),
      name: txt($a.find('.hot-heat-athlete__name--full')) || txt($a.find('.athlete-name')),
      short: txt($a.find('.hot-heat-athlete__name--short')),
      singlet: $a.attr('data-athlete-singlet') || classValue($a, 'hot-heat-athlete--singlet-'),
      country: $a.find('.athlete-country-flag').attr('title') || null,
      flag: bgUrl($a.find('.athlete-country-flag')),
      photo: bgUrl($photo) || $a.find('.headshot[data-img-src]').attr('data-img-src') || null,
      place: num(classValue($a, 'hot-heat-athlete--athlete-place-')),
      winner: $a.hasClass('hot-heat-athlete--advance-winner'),
      status: $a.attr('data-athlete-status') || null,
      total: num(txt($a.find('.hot-heat-athlete__score'))),
      counted: txt($a.find('.hot-heat-athlete__counted-waves')),
      situation: txt($a.find('.hot-heat-athlete__difference')), // "Win By 12.70", "Needs 7.21", "Combo 14.33"
      advancement: txt($a.find('.hot-heat-athlete__advancement')), // "Adv. to Round 2"
      advancesTo: dash(txt($a.find('.advanced-to .primary'))),
      eventPlace: dash(txt($a.find('.event-place .primary'))),
      points: dash(txt($a.find('.event-points .primary'))),
      waves: [],
    });
  });

  // Photos that only appear in the wave-grid avatars.
  $h.find('.hot-heat__wave-avatars .hot-heat-athlete').each((_, a) => {
    const $a = $(a);
    const singlet = classValue($a, 'hot-heat-athlete--singlet-');
    const athlete = athletes.find((x) => x.singlet === singlet);
    const src = $a.find('.headshot[data-img-src]').attr('data-img-src') || bgUrl($a.find('.headshot-image'));
    if (athlete && !athlete.photo && src) athlete.photo = src;
  });

  // Full wave list: each .wave-item is a row with one cell per athlete,
  // in the order of .hot-heat__wave-avatars.
  const avatarOrder = [];
  $h.find('.hot-heat__wave-avatars .hot-heat-athlete').each((_, a) => {
    avatarOrder.push(classValue($(a), 'hot-heat-athlete--singlet-'));
  });
  $h.find('.wave-scroller-wrap .wave-item').each((_, row) => {
    const $row = $(row);
    const n = num(txt($row.find('.wave-number')));
    $row.children('.wave').each((col, w) => {
      const $w = $(w);
      const waveId = waveIdFrom($w);
      if ($w.hasClass('wave--empty') && !waveId) return;
      const singlet = avatarOrder[col];
      const athlete = (singlet && athletes.find(x => x.singlet === singlet)) || athletes[col];
      if (!athlete) return;
      athlete.waves.push({
        id: waveId,
        n,
        score: num(txt($w.find('.wave-score'))),
        counted: $w.hasClass('wave--counted'),
      });
    });
  });

  // No wave grid (round cards): use the two counted waves.
  for (const a of athletes) {
    if (a.waves.length) continue;
    const $a = $h.find(`.hot-heat__athletes > .hot-heat-athlete[data-athlete-id="${a.id}"]`);
    $a.find('.wave1 .wave, .wave2 .wave').each((_, w) => {
      const $w = $(w);
      const wid = waveIdFrom($w);
      if (wid) a.waves.push({ id: wid, n: null, score: num(txt($w.find('.wave-score'))), counted: true });
    });
  }

  return {
    id,
    status,
    name,
    eventId: ctx.eventId ?? null,
    roundId: ctx.roundId ?? null,
    round: ctx.round ?? null,
    heatNumber: ctx.heatNumber ?? null,
    athletes,
  };
}

// ---------- navigation ----------
function normalizeStatus(s) {
  const t = (s || '').toLowerCase();
  if (/complet/.test(t)) return 'completed';
  if (/progress|in the water|live/.test(t)) return 'live';
  if (/upcoming|next/.test(t)) return 'upcoming';
  if (/standby|on hold|hold/.test(t)) return 'standby';
  return t || null;
}

// Men's / Women's tabs.
export function parseEventTabs(html) {
  const $ = typeof html === 'function' ? html : cheerio.load(html || '');
  const events = [];
  $('.post-event-watch-round-nav__toggle-items a, .post-event-watch-nav--event a').each((_, a) => {
    const $a = $(a);
    const id = idFromHref($a.attr('href'), 'statEventId');
    if (!id || events.some((e) => e.id === id)) return;
    const label = txt($a.find('.round-name')) || $a.attr('title') || '';
    events.push({
      id,
      label,
      gender: /women/i.test(label) ? 'F' : /men/i.test(label) ? 'M' : null,
      status: normalizeStatus(txt($a.find('.round-status'))),
      statusText: txt($a.find('.round-status')),
      inWater: $a.find('.live-indicator').length > 0,
    });
  });
  return events;
}

// Round tabs (Round 1, Round 2, Bracket...).
export function parseRoundNav(html) {
  const $ = typeof html === 'function' ? html : cheerio.load(html || '');
  const rounds = [];
  $('.post-event-watch-round-nav__item a').each((_, a) => {
    const $a = $(a);
    // Category tabs can carry the previous roundId as well.
    if ($a.closest('.post-event-watch-nav--event, .post-event-watch-round-nav__toggle-items').length) return;
    const id = idFromHref($a.attr('href'), 'roundId');
    if (!id || rounds.some((r) => r.id === id)) return;
    const statusText = txt($a.find('.round-status'));
    rounds.push({
      id,
      name: txt($a.find('.round-name')),
      heats: num(txt($a.find('.round-heats'))),
      status: normalizeStatus(statusText), // completed | live | upcoming | standby
      statusText,
      selected: $a.closest('.post-event-watch-round-nav__item').hasClass('selected'),
    });
  });
  return rounds;
}

// Heats of a round (grid or bracket).
export function parseHeatGrid(html, ctx = {}) {
  const $ = typeof html === 'function' ? html : cheerio.load(html || '');
  const heats = [];
  $('[data-heat-id]').each((_, wrap) => {
    const $w = $(wrap);
    const el = $w.find('.hot-heat').get(0);
    if (!el) return;
    const heat = parseHeat($, el, {
      ...ctx,
      round: num($w.attr('data-round-number')),
      heatNumber: num($w.attr('data-heat-number')),
    });
    if (heat.id && !heats.some((h) => h.id === heat.id)) heats.push(heat);
  });
  return heats;
}

export function parseCurrentHeats(html) {
  const $ = typeof html === 'function' ? html : cheerio.load(html || '');
  const live = [];
  $('.hot-heat').each((_, el) => live.push(parseHeat($, el)));
  const languages = [];
  $('.language-drop-down li a').each((_, a) => {
    const m = ($(a).attr('href') || '').match(/language=(\w+)/);
    if (m) languages.push({ code: m[1], label: txt($(a)) });
  });
  return { live, languages };
}

// AJAX response from the event page (requestName=postEventWatch).
export function parseWatchJson(json) {
  const pir = json.postInsertReplace || {};
  const mr = Object.fromEntries((json.multiReplace || []).map((m) => [m.selector, m.html || '']));
  const find = (part) => Object.entries(mr).find(([sel]) => sel.includes(part))?.[1] || '';
  const current = parseCurrentHeats(pir['current-heats']?.html);
  return {
    pbv: json.packageBuildVersion || null,
    title: (json.pageTitle || '').replace(/\s*\|.*$/, ''),
    currentHeatIds: json.eventCurrentHeatIds || [],
    events: parseEventTabs(find('heats-header')),
    rounds: parseRoundNav(pir['round-nav']?.html),
    gridHtml: find('heat-grid'),
    live: current.live,
    languages: current.languages,
  };
}

// Only the live player for this post and language, never a related clip.
export function parseLiveVideo($, postId, language) {
  for (const el of $('[data-embed-url]')) {
    const src = $(el).attr('data-embed-url');
    if (!src.startsWith('/videoembed?')) continue;
    const params = new URLSearchParams(src.split('?')[1]);
    const id = params.get('providerVideoId');
    if (params.get('isLive') === '1' && params.get('contentId') === postId &&
        params.get('language') === language && params.get('providerCode') === 'aws' &&
        /^\d+$/.test(id)) return id;
  }
  return null;
}

// Full page (bootstrap): event name, pbv and men's/women's tabs.
export function parseEventPage(html, postId, language) {
  const $ = cheerio.load(html);
  const pbv = html.match(/packageBuildVersion['"]?\s*[:=]\s*['"]([\w-]+)['"]/)?.[1] || null;
  const eventName = txt($('.post-event-watch-header__title, .new-page-header h1, h1').first());
  return { pbv, eventName, events: parseEventTabs($), videoId: parseLiveVideo($, postId, language) };
}

// "View details" popup of a heat.
export function parseHeatDetails(json) {
  const $ = cheerio.load(json?.content || '');
  const el = $('.hot-heat').get(0);
  const heat = el ? parseHeat($, el) : null;
  const meta = [];
  $('.post-event-watch-heat-details-header__title-meta > div').each((_, d) => {
    const t = txt($(d));
    if (t) meta.push(t);
  });
  const stats = [];
  $('.stat-bar__stat').each((_, s) => {
    const label = txt($(s).find('.label'));
    const value = txt($(s).find('.value'));
    if (label && value) stats.push({ label, value });
  });
  return {
    name: txt($('.post-event-watch-heat-details-header__title-heat-name')) || heat?.name || null,
    meta, // ["Completed", "December 9, 2026", "44 minute duration"]
    stats, // [{label: "Total waves", value: "6"}, ...]
    heat,
  };
}

export function parseJudges(json) {
  const $ = cheerio.load(json?.content || '');
  const judges = [];
  $('.judge-score').each((_, el) => {
    const $j = $(el);
    const $flag = $j.find('.country-flag');
    judges.push({
      country: $flag.attr('title') || null,
      flag: bgUrl($flag),
      score: num(txt($j.find('.judge-score-point'))),
    });
  });
  return judges;
}
