import { load } from 'cheerio';
import { parseEventTabs, parseRoundNav, parseLiveVideo, parseHeat, parseHeatGrid, parseJudges } from '../lib/parse.js';
import { acceptVotes, completePanel, fillWaveIds, retainPublishedScores, trackWaves } from '../lib/judges.js';
import { parseNextCall } from '../lib/next-call.js';

const origin = 'https://www.worldsurfleague.com';
const timestamp = () => new Date().toISOString();

// Only simple GETs. WSL permits cross-origin reads of these pages, but its
// AJAX-only headers are not included in the preflight response.
async function read(url, signal) {
  const request = new AbortController();
  const abort = () => request.abort();
  if (signal.aborted) abort();
  signal.addEventListener('abort', abort, {once:true});
  const timeout = setTimeout(abort, 15000);
  try {
    const response = await fetch(url, { credentials:'omit', cache:'no-store', signal:request.signal });
    if (!response.ok) throw new Error('WSL HTTP ' + response.status);
    return await response.text();
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

export function parseBoard(html, postId, lang) {
  const $ = load(html);
  const events = parseEventTabs($);
  const rounds = parseRoundNav($);
  const grid = $('.post-event-watch-heat-grid').first();
  const eventId = grid.attr('data-event-id') || events.find(e => e.inWater)?.id || events[0]?.id;
  const roundId = rounds.find(r => r.selected)?.id;
  const heats = grid.length ? parseHeatGrid(grid.html(), { eventId, roundId }) : [];
  const live = $('.post-event-watch-current-heats .hot-heat').toArray().map(el => parseHeat($, el));
  return { events, rounds, eventId, roundId, heats, live,
    name: $('.post-event-watch-header__title, .new-page-header h1, h1').first().text().trim(),
    videoId: parseLiveVideo($, postId, lang) };
}

export function createReader({eventUrl, video}, send, signal) {
  const postId = new URL(eventUrl).pathname.split('/')[2];
  const state = {event: {url: eventUrl, name: '', languages: []}, video, wslVideo: {},
    events: [], live: [], judges: {}, localTv: false, updatedAt: null, error: null };
  let tracked = new Map();
  let last = '';
  const pending = new Set();
  const lastFetch = new Map();
  const retryAt = new Map();
  const pendingVotes = new Set();
  let selected = {};
  let call = {};

  function publish() {
    const key = JSON.stringify([state.events, state.live, state.event, state.wslVideo, state.error]);
    if (last === key) return;
    last = key;
    state.updatedAt = timestamp();
    send('state', state);
  }

  function mergeGrid(page) {
    const event = state.events.find(e => e.id === page.eventId);
    if (!event || !page.roundId) return;
    event.rounds = page.rounds.map(r => ({ ...r, heats: r.id === page.roundId ? page.heats :
      event.rounds.find(old => old.id === r.id)?.heats || [] }));
    lastFetch.set(event.id + '/' + page.roundId, Date.now());
    lastFetch.set(event.id + '/', Date.now());
  }

  async function refreshSelection() {
    const {eventId, roundId} = selected;
    if (!eventId || signal.aborted) return;
    const key = eventId + '/' + (roundId || '');
    const event = state.events.find(e => e.id === eventId);
    const round = event?.rounds.find(r => r.id === roundId);
    const ttl = round?.status === 'completed' ? 600000 : 30000;
    if (!event || pending.has(key) || Date.now() - (lastFetch.get(key) || 0) < ttl) return;
    pending.add(key);
    lastFetch.set(key, Date.now());
    try {
      const url = new URL(eventUrl);
      url.search = new URLSearchParams({language:'pt', statEventId:eventId, ...(roundId && {roundId})});
      const page = parseBoard(await read(url, signal), postId, 'pt');
      if (page.eventId !== eventId || (roundId && page.roundId !== roundId)) throw new Error('Rodada indisponível');
      mergeGrid(page);
      publish();
    } catch {
      lastFetch.delete(key);
      if (!signal.aborted) send('roundError', {eventId, roundId});
    } finally { pending.delete(key); }
  }

  function updateLive(live) {
    const fresh = [];
    for (const h of live) {
      const previous = state.live.find(old => old.id === h.id);
      const event = state.events.find(e => e.rounds.some(r => r.heats.some(card => card.id === h.id)))
        || state.events.find(e => e.inWater);
      const round = event?.rounds.find(r => r.heats.some(card => card.id === h.id));
      const card = round?.heats.find(c => c.id === h.id);
      h.eventId = event?.id || previous?.eventId;
      h.roundId = round?.id || previous?.roundId;
      h.heatNumber = card?.heatNumber;
      h.round = card?.round;
      fillWaveIds(h, previous);
      retainPublishedScores(h, previous);
      if (!previous) continue;
      const scores = new Map(previous.athletes.flatMap(a => a.waves.map(w => [w.id, w.score])));
      for (const a of h.athletes) for (const w of a.waves) {
        if (w.id && w.score != null && scores.get(w.id) !== w.score) {
          fresh.push({ ...w, heat:h.name, athlete:a.name, singlet:a.singlet, photo:a.photo });
        }
      }
    }
    state.live = live;
    const next = trackWaves(live, tracked, state.judges);
    tracked = next.waves;
    state.judges = next.judges;
    for (const id of retryAt.keys()) if (!tracked.has(id)) retryAt.delete(id);
    publish();
    if (fresh.length) send('waves', fresh);
    votes();
  }

  async function scoreboard() {
    const url = new URL(eventUrl);
    url.search = new URLSearchParams({ language:'pt', rnd:Date.now() });
    const page = parseBoard(await read(url, signal), postId, 'pt');
    if (!page.events.length && !page.videoId && !page.live.length) throw new Error('Placar indisponível');
    if (page.events.length || page.live.length) send('open');
    state.event.name = page.name;
    state.wslVideo.pt = page.videoId;
    if (!page.events.length && !page.live.length) state.error = 'Placar indisponível';
    else state.error = null;
    state.events = page.events.map(e => ({ ...e, rounds:state.events.find(old => old.id === e.id)?.rounds || [] }));
    mergeGrid(page);
    updateLive(page.live);
    refreshSelection();
    return page.live.some(h => h.status === 'active') ? 4000 : 30000;
  }

  async function english() {
    const html = await read(eventUrl + '?language=en', signal);
    state.wslVideo.en = parseLiveVideo(load(html), postId, 'en');
    if (state.event.name) publish();
  }

  async function nextCall() {
    try {
      const html = await read(origin + '/', signal);
      if (!/\/events\/\d{4}\//.test(html)) throw new Error('WSL indisponível');
      call = { nextCall:parseNextCall(html, eventUrl), checkedAt:timestamp(), error:null };
    } catch { call.error = 'WSL indisponível'; }
    send('nextCall', {...call, serverTime:timestamp()});
  }

  function votes() {
    if (signal.aborted) return;
    const waves = [...tracked.values()].sort((a,b) => Number(a.score != null) - Number(b.score != null));
    for (const wave of waves) {
      const {id} = wave;
      if (pendingVotes.size >= 4) break;
      if (pendingVotes.has(id) || completePanel(state.judges[id]) || retryAt.get(id) > Date.now()) continue;
      pendingVotes.add(id);
      retryAt.set(id, Date.now() + 1000);
      read(origin + '/wave-judges-scores?waveId=' + id + '&rnd=' + Date.now(), signal).then(body => {
        if (tracked.get(id) !== wave) return;
        const judges = parseJudges(JSON.parse(body));
        if (!acceptVotes(state.judges[id], judges)) return;
        state.judges[id] = judges;
        state.updatedAt = timestamp();
        send('judges', {waveId:id, judges, updatedAt:state.updatedAt});
      }).catch(() => retryAt.set(id, Date.now() + 5000)).finally(() => pendingVotes.delete(id));
    }
  }

  function select(choice) {
    selected = choice;
    return refreshSelection();
  }
  return { scoreboard, english, nextCall, votes, select };
}
