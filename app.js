// Reads the WSL event (men's and women's), extracts heats, waves and judges'
// scores, and pushes everything to browsers in real time over SSE.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { createFeed, liveTask } from './lib/live-tasks.js';
import { createJudgeReader, completePanel, trackWaves, acceptVotes, fillWaveIds, retainPublishedScores } from './lib/judges.js';
import { savedRounds } from './lib/saved.js';
import { parseNextCall } from './lib/next-call.js';
import {
  parseEventPage, parseWatchJson, parseHeatGrid, parseHeatDetails, parseJudges,
} from './lib/parse.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const CONFIG = {
  publicUrl: process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL,
  // Event post (the "Watch" page) on the WSL site.
  eventUrl: (process.env.WSL_URL ||
    'https://www.worldsurfleague.com/posts/557335/its-on-day-2-of-the-lexus-pipe-masters').split('?')[0],
  pollMs: Math.max(10_000, Number(process.env.POLL_MS || 15_000)),
  // Official YouTube: a channel ID (UC...) or a video ID.
  video: {
    pt: process.env.YT_PT || 'UCN9FHmKG68xOrY0-c79y9ZA', // WSL Brasil
    en: process.env.YT_EN || 'UChuLeaTGRcfzo0UjL-2qSbQ', // World Surf League
  },
};

const UA = 'Mozilla/5.0 (compatible; surf-live/1.0)';
const BASE = new URL(CONFIG.eventUrl).origin;
const POST_ID = new URL(CONFIG.eventUrl).pathname.match(/^\/posts\/(\d+)/)?.[1];
const CACHE_FILE = path.join(__dirname, 'data', 'cache.json');

// ---------- state ----------
const state = {
  event: null, // { name, title, url, languages }
  events: [], // [{ id, label, gender, status, rounds: [{ id, name, status, heats: [...] }] }]
  live: [], // heats in the water, with every wave
  judges: {}, // waveId -> judges (live waves)
  updatedAt: null,
  error: null,
};
let pbv = null; // WSL site build version, required on AJAX requests
const roundFetchedAt = new Map(); // roundId -> timestamp
const judgesCache = new Map(); // waveId -> { score, judges }
const heatCache = new Map(); // heatId -> details (completed heats are saved to disk)

// ---------- disk cache ----------
async function loadCache() {
  try {
    const data = JSON.parse(await fs.readFile(CACHE_FILE, 'utf8'));
    for (const [k, v] of Object.entries(data.judges || {})) judgesCache.set(k, v);
    for (const [k, v] of Object.entries(data.heats || {})) heatCache.set(k, v);
    console.log(`[cache] ${heatCache.size} baterias e ${judgesCache.size} ondas carregadas do disco`);
  } catch { /* first run */ }
}
let saveTimer = null;
function saveCache() {
  if (!diskCache) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const heats = Object.fromEntries([...heatCache].filter(([, v]) => v.heat?.status === 'over'));
    const judges = Object.fromEntries(judgesCache);
    try {
      await fs.mkdir(path.dirname(CACHE_FILE), { recursive: true });
      await fs.writeFile(CACHE_FILE, JSON.stringify({ heats, judges }));
    } catch (error) {
      console.warn('[cache] Não foi possível salvar as notas no disco', error.message);
    }
  }, 2000);
}

// ---------- WSL requests ----------
async function fetchPage(language = 'pt') {
  const res = await fetch(`${CONFIG.eventUrl}?language=${language}`, {
    headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} na página do evento`);
  const boot = parseEventPage(await res.text(), POST_ID, language);
  if (boot.pbv) pbv = boot.pbv;
  return boot;
}

// The two editions have separate player IDs. Keep discovery off the scores loop.
const wslVideo = {};
async function refreshWslVideo(language) {
  try {
    const { videoId } = await fetchPage(language);
    if (wslVideo[language] !== videoId) {
      wslVideo[language] = videoId;
      broadcast('state', snapshot());
    }
  } catch (e) {
    console.warn('[WSL video]', language, e.message);
  }
}

// The site's AJAX requests: they return JSON only with pbv + the Ajax-Request header.
async function ajax(params, requestName, retry = true) {
  if (!pbv) await fetchPage();
  const url = `${CONFIG.eventUrl}?${params}&rnd=${Date.now()}&pbv=${encodeURIComponent(pbv)}&requestName=${requestName}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Ajax-Request': requestName, 'X-Requested-With': 'XMLHttpRequest', 'Cache-Control': 'no-cache' },
    cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} em ${requestName}`);
  const body = await res.text();
  try {
    const json = JSON.parse(body);
    if (json.packageBuildVersion) pbv = json.packageBuildVersion;
    return json;
  } catch {
    // HTML came back: the site was probably updated (new pbv). Refresh it and try once more.
    if (!retry) throw new Error(`resposta inesperada em ${requestName}`);
    pbv = null;
    return ajax(params, requestName, false);
  }
}

const fetchJudges = createJudgeReader(async waveId => {
  const res = await fetch(`${BASE}/wave-judges-scores?waveId=${waveId}&rnd=${Date.now()}`, {
    headers: { 'User-Agent': UA, 'X-Requested-With': 'XMLHttpRequest' },
    cache: 'no-store', signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} nas notas dos juízes`);
  return parseJudges(await res.json());
}, judgesCache, saveCache);

let tracked = new Map();
let lastLiveCheck = 0;

// Poll only unfinished votes between event updates. Each change is sent
// separately so a slow response doesn't hold up the scoreboard or other waves.
function refreshJudges(pendingOnly = false) {
  const waves = [...tracked.values()].filter(w => {
    if (w.score == null) return w.active && !completePanel(state.judges[w.id]);
    return (!pendingOnly || w.active) && (judgesCache.get(w.id)?.score !== w.score || !completePanel(state.judges[w.id]));
  });
  return pool(waves, 4, async wave => {
    const { id, score } = wave;
    if (!feed.active || tracked.get(id) !== wave) return;
    const judges = await fetchJudges(id, score);
    if (tracked.get(id) !== wave || !acceptVotes(state.judges[id], judges)) return;
    state.judges[id] = judges;
    state.updatedAt = new Date().toISOString();
    broadcast('judges', { waveId: id, judges, updatedAt: state.updatedAt });
  });
}

// Runs tasks with a concurrency limit, so the WSL site isn't hit with too many at once.
async function pool(items, limit, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) {
      const item = queue.shift();
      try { await fn(item); } catch (e) { console.warn('[pool]', e.message); }
    }
  }));
}

// ---------- polling ----------
function roundTtl(status) {
  if (status === 'completed') return 10 * 60_000;
  if (status === 'live') return CONFIG.pollMs;
  return 60_000; // upcoming / standby
}

let lastPayload = '';

async function poll() {
  const liveAtStart = state.live;
  if (!state.event) {
    const boot = await fetchPage();
    state.event = { name: boot.eventName, title: boot.eventName, url: CONFIG.eventUrl, languages: [] };
    state.events = boot.events.map((e) => ({ ...e, rounds: [] }));
    wslVideo.pt = boot.videoId;
    lastPtCheck = Date.now();
    broadcast('state', snapshot());
    if (feed.active) checkEnglish();
  }

  // 1) Current state of each event (men's/women's): rounds, statuses, and the heat in the water.
  const liveById = new Map();
  for (const ev of state.events) {
    const w = parseWatchJson(await ajax(`language=pt&statEventId=${ev.id}&trigger=live`, 'postEventWatch'));
    for (const t of w.events) {
      const target = state.events.find((e) => e.id === t.id);
      if (target) Object.assign(target, { status: t.status, statusText: t.statusText, inWater: t.inWater });
    }
    ev.rounds = w.rounds.map((r) => ({ ...r, heats: ev.rounds.find((x) => x.id === r.id)?.heats || [] }));
    // The live response already contains the selected round's heat grid.
    const selected = ev.rounds.find(r => r.selected);
    if (selected && w.gridHtml) {
      const heats = parseHeatGrid(w.gridHtml, { eventId: ev.id, roundId: selected.id });
      if (heats.length) {
        selected.heats = heats;
        roundFetchedAt.set(selected.id, Date.now());
      }
    }
    if (w.languages.length) state.event.languages = w.languages;
    for (const h of w.live) if (h.id) liveById.set(h.id, h);
  }

  // 2) Heats of each round (more often for rounds in progress).
  const now = Date.now();
  for (const ev of state.events) {
    for (const r of ev.rounds) {
      if (now - (roundFetchedAt.get(r.id) || 0) < roundTtl(r.status)) continue;
      const w = parseWatchJson(await ajax(`language=pt&statEventId=${ev.id}&roundId=${r.id}&trigger=round`, 'postEventWatch'));
      r.heats = parseHeatGrid(w.gridHtml, { eventId: ev.id, roundId: r.id });
      roundFetchedAt.set(r.id, now);
    }
  }

  // 3) Heats in the water: which event/round they belong to, and the judges for each wave.
  const live = [...liveById.values()].map((h) => {
    const newer = state.live.find(current => current.id === h.id && current.status === 'active');
    if (state.live !== liveAtStart && h.status === 'active' && newer) return newer;
    for (const ev of state.events) {
      for (const r of ev.rounds) {
        const found = r.heats.find((x) => x.id === h.id);
        if (found) return { ...h, eventId: ev.id, eventLabel: ev.label, roundId: r.id, round: found.round, heatNumber: found.heatNumber };
      }
    }
    return h;
  });
  for (const heat of live) {
    const previous = state.live.find(h => h.id === heat.id);
    fillWaveIds(heat, previous);
    retainPublishedScores(heat, previous);
  }

  // Waves that arrived in this cycle (for the animation and the toast).
  const prev = new Set(state.live.flatMap((h) => h.athletes.flatMap((a) => a.waves.map((w) => `${w.id}:${w.score}`))));
  const fresh = [];
  if (state.updatedAt) {
    for (const h of live) for (const a of h.athletes) for (const w of a.waves) {
      if (w.score != null && !prev.has(`${w.id}:${w.score}`)) fresh.push({ heat: h.name, athlete: a.name, singlet: a.singlet, photo: a.photo, ...w });
    }
  }
  state.live = live;
  state.error = null;
  lastLiveCheck = Date.now();
  publishLive(fresh);
  if (feed.active) refreshJudges();
}

async function refreshActiveDetails() {
  const active = state.live.filter(h => h.status === 'active' && h.eventId);
  await pool(active, 2, async heat => {
    const details = await loadHeat(heat.eventId, heat.id);
    if (!state.live.includes(heat) || details.heat?.id !== heat.id) return;
    // Heat details give wave IDs and the official average before the slower round refresh.
    const next = { ...heat, ...details.heat, eventId: heat.eventId,
      eventLabel: heat.eventLabel, roundId: heat.roundId, round: heat.round, heatNumber: heat.heatNumber };
    fillWaveIds(next, heat);
    retainPublishedScores(next, heat);
    state.live = state.live.map(h => h === heat ? next : h);
    lastLiveCheck = Date.now();
    publishLive([]);
  });
}

function publishLive(fresh) {
  const next = trackWaves(state.live, tracked, state.judges);
  tracked = next.waves;
  state.judges = next.judges;
  const payload = JSON.stringify({ ...state, updatedAt: undefined, judges: undefined });
  if (payload !== lastPayload) {
    lastPayload = payload;
    state.updatedAt = new Date().toISOString();
    broadcast('state', snapshot());
    if (fresh.length) broadcast('waves', fresh);
  }
}

async function refreshScores() {
  let delay = CONFIG.pollMs;
  try {
    const t = Date.now();
    await poll();
    console.log(`[poll] ok em ${Date.now() - t}ms · na água: ${state.live.map((h) => `${h.name} (${h.status})`).join(', ') || 'nada'}`);
  } catch (e) {
    state.error = e.message;
    console.error('[poll] erro:', e.message);
    broadcast('status', { error: e.message });
    if (!state.updatedAt) broadcast('state', snapshot());
    delay = Math.min(CONFIG.pollMs * 4, 60_000); // backoff
  }
  return delay;
}

// ---------- heat details (on demand) ----------
const inflight = new Map();

async function loadHeat(eventId, heatId) {
  const data = await ajax(`heatId=${heatId}&language=pt&statEventId=${eventId}`, 'postEventWatchHeatDetailsPopup');
  return parseHeatDetails(data);
}

async function heatDetails(eventId, heatId) {
  const cached = heatCache.get(heatId);
  if (cached && (cached.heat?.status === 'over' || Date.now() - cached.fetchedAt < 10_000)) return cached;
  if (inflight.has(heatId)) return inflight.get(heatId);

  const job = (async () => {
    const d = await loadHeat(eventId, heatId);
    const waves = (d.heat?.athletes || []).flatMap((a) => a.waves).filter(w => w.id && (w.score != null || d.heat.status === 'active'));
    const judges = {};
    await pool(waves, 4, async w => {
      const current = d.heat.status === 'active' && state.judges[w.id];
      judges[w.id] = current || await fetchJudges(w.id, w.score);
    });
    const result = { ...d, eventId, judges, fetchedAt: Date.now() };
    if (d.heat?.status === 'over') {
      if (waves.every(w => completePanel(judges[w.id]))) {
        heatCache.set(heatId, result);
        saveCache();
      }
    } else heatCache.set(heatId, result);
    return result;
  })();
  inflight.set(heatId, job);
  try { return await job; } finally { inflight.delete(heatId); }
}

// ---------- YouTube ----------
const videoResolved = {}; // lang -> { id, live, title }

async function resolveYouTube(id) {
  if (!/^UC[\w-]{22}$/.test(id)) return { id, live: null, title: null };
  const html = await fetch(`https://www.youtube.com/channel/${id}/live`, {
    headers: { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'en' },
    signal: AbortSignal.timeout(15_000),
  }).then((r) => r.text());
  const vid = html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})"/)?.[1];
  const live = /"isLiveNow":true|"isLive":true/.test(html);
  const title = html.match(/<meta name="title" content="([^"]*)"/)?.[1] || null;
  return vid ? { id: vid, live, title } : { id: null, live: false, title: null };
}

async function refreshVideos() {
  for (const [lang, id] of Object.entries(CONFIG.video)) {
    if (!id) continue;
    try {
      const r = await resolveYouTube(id);
      const changed = JSON.stringify(r) !== JSON.stringify(videoResolved[lang]);
      videoResolved[lang] = r;
      if (changed) {
        console.log(`[video] ${lang}: ${r.id ? `${r.id} (${r.live ? 'ao vivo' : 'gravado'}) ${r.title || ''}` : 'canal sem live agora'}`);
        broadcast('state', snapshot());
      }
    } catch (e) {
      console.warn('[video]', lang, e.message);
    }
  }
}

// The YouTube live only counts if it is this event (WSL's channel can be showing another stage).
function matchesEvent(ytTitle, eventName) {
  if (!ytTitle || !eventName) return false;
  const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const words = norm(eventName).split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  const yt = norm(ytTitle);
  const hits = words.filter((w) => yt.includes(w)).length;
  return words.length > 0 && hits >= Math.min(2, words.length);
}

// ---------- SSE ----------
let diskCache = false;
let localTv = false;
let tvUrl = CONFIG.publicUrl ? CONFIG.publicUrl.replace(/\/$/, '') + '/tv' : null;

export async function initLocal(port, allowDiscovery) {
  diskCache = true;
  localTv = allowDiscovery;
  tvUrl ??= `http://${lanIp()}:${port}/tv`;
  feed = createFeed(tick);
  await loadCache();
}

function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) return i.address;
  }
  return 'localhost';
}
function snapshot() {
  const video = {};
  for (const [lang, v] of Object.entries(videoResolved)) {
    video[lang] = { ...v, matchesEvent: matchesEvent(v.title, state.event?.name) };
  }
  const data = { ...state, video, wslVideo, pollMs: CONFIG.pollMs, tvUrl, localTv };
  if (!state.live.length && !state.events.some(e => e.rounds.some(r => r.heats.length))) {
    const saved = savedRounds(POST_ID, heatCache.values());
    if (saved.length) {
      data.saved = true;
      data.events = saved;
      data.event = { ...data.event, name: data.event?.name || 'Lexus Pipe Masters', url: CONFIG.eventUrl };
    }
  }
  return data;
}

function broadcast(event, data) {
  feed.broadcast(event, data);
}

// Poll the homepage independently, including during standby and scores failures.
let callState = { nextCall: null, checkedAt: null, error: null };
const callSnapshot = () => ({ ...callState, serverTime: new Date().toISOString() });
async function refreshNextCall() {
  try {
    const response = await fetch('https://www.worldsurfleague.com/', {
      headers: { 'User-Agent': UA, 'Cache-Control': 'no-cache' },
      cache: 'no-store', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('WSL HTTP ' + response.status);
    const html = await response.text();
    // Treat challenge/error pages as failures, preserving the last confirmed time.
    if (!/\/events\/\d{4}\//.test(html)) throw new Error('Página WSL indisponível');
    const date = Date.parse(response.headers.get('date'));
    callState = {
      nextCall: parseNextCall(html, CONFIG.eventUrl, Number.isFinite(date) ? date : Date.now()),
      checkedAt: new Date().toISOString(), error: null,
    };
  } catch (error) {
    callState.error = error.message;
    console.warn('[next call]', error.message);
  }
  broadcast('next-call', callSnapshot());
}

// End a hosted connection before the function timeout. EventSource reconnects
// automatically. The local server has no deadline.
let feed = createFeed(tick, 270_000);
const checkScores = liveTask(refreshScores, CONFIG.pollMs);
const checkCall = liveTask(refreshNextCall, 30_000);
const checkEnglish = liveTask(() => refreshWslVideo('en'), 300_000);
const checkVideos = liveTask(refreshVideos, 120_000);
const checkDetails = liveTask(refreshActiveDetails, 3000);
let lastPtCheck = 0;
let lastKeepAlive = 0;

function tick() {
  const now = Date.now();
  checkScores();
  checkCall();
  checkVideos();
  if (state.event) {
    checkEnglish();
    if (now - lastPtCheck >= 300_000) {
      lastPtCheck = now;
      refreshWslVideo('pt');
    }
  }
  if (now - lastLiveCheck < Math.max(60000, CONFIG.pollMs * 2)) {
    if (state.live.some(h => h.status === 'active')) checkDetails();
    refreshJudges(true);
  }
  if (now - lastKeepAlive >= 20_000) {
    lastKeepAlive = now;
    feed.keepAlive();
  }
}

// ---------- HTTP ----------
const json = (res, code, data) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(data));
};

export async function handleApi(req, res, pathname, searchParams) {
  res.setHeader('Cache-Control', 'no-store');
  if (pathname === '/healthz') return json(res, 200, { ok: true, surfLive: true });

  if (pathname === '/api/stream') {
    return feed.connect(req, res, { state: snapshot(), 'next-call': callSnapshot() });
  }

  if (pathname === '/api/state') {
    if (!feed.active) await checkScores();
    return json(res, 200, snapshot());
  }
  if (pathname === '/api/next-call') {
    await checkCall();
    return json(res, 200, callSnapshot());
  }

  if (pathname === '/api/heat') {
    const eventId = searchParams.get('event');
    const heatId = searchParams.get('id');
    if (!/^\d+$/.test(eventId || '') || !/^\d+$/.test(heatId || '')) return json(res, 400, { error: 'event e id são obrigatórios' });
    try {
      return json(res, 200, await heatDetails(eventId, heatId));
    } catch (e) {
      return json(res, 502, { error: e.message });
    }
  }

  if (pathname === '/api/tv-qr.svg') {
    const url = new URL(tvUrl || `https://${req.headers.host}/tv`);
    const language = searchParams.get('language');
    if (['pt', 'en'].includes(language)) url.searchParams.set('language', language);
    const svg = await QRCode.toString(url.href, { type: 'svg', margin: 1 });
    res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' });
    res.end(svg);
    return;
  }

  res.writeHead(404).end();
}
