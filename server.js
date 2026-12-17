// Reads the WSL event (men's and women's), extracts heats, waves and judges'
// scores, and pushes everything to browsers in real time over SSE.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { localRequest, tvService } from './lib/tv.js';
import { createJudgeReader, completePanel, trackWaves, acceptVotes, fillWaveIds } from './lib/judges.js';
import { savedRounds } from './lib/saved.js';
import { parseNextCall } from './lib/next-call.js';
import {
  parseEventPage, parseWatchJson, parseHeatGrid, parseHeatDetails, parseJudges,
} from './lib/parse.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const CONFIG = {
  port: Number(process.env.PORT || 3000),
  publicUrl: process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL,
  // Event post (the "Watch" page) on the WSL site.
  eventUrl: (process.env.WSL_URL ||
    'https://www.worldsurfleague.com/posts/557335/its-on-day-2-of-the-lexus-pipe-masters').split('?')[0],
  // The WSL caches for 20 s; polling faster than that brings nothing new.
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
    headers: { 'User-Agent': UA, 'Ajax-Request': requestName, 'X-Requested-With': 'XMLHttpRequest' },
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
  const res = await fetch(`${BASE}/wave-judges-scores?waveId=${waveId}`, {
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
    return !pendingOnly && (judgesCache.get(w.id)?.score !== w.score || !completePanel(state.judges[w.id]));
  });
  return pool(waves, 4, async wave => {
    const { id, score } = wave;
    if (tracked.get(id) !== wave) return;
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
  if (!state.event) {
    const boot = await fetchPage();
    state.event = { name: boot.eventName, title: boot.eventName, url: CONFIG.eventUrl, languages: [] };
    state.events = boot.events.map((e) => ({ ...e, rounds: [] }));
    wslVideo.pt = boot.videoId;
    broadcast('state', snapshot());
    refreshWslVideo('en');
    setInterval(() => {
      refreshWslVideo('pt');
      refreshWslVideo('en');
    }, 300_000);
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
    for (const ev of state.events) {
      for (const r of ev.rounds) {
        const found = r.heats.find((x) => x.id === h.id);
        if (found) return { ...h, eventId: ev.id, eventLabel: ev.label, roundId: r.id, round: found.round, heatNumber: found.heatNumber };
      }
    }
    return h;
  });
  for (const heat of live) fillWaveIds(heat, state.live.find(h => h.id === heat.id));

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
  refreshJudges();

  // The details endpoint may know the wave ID before the live widget does.
  // Never hold up a new heat, other judges, or the next poll waiting for it.
  const missing = live.filter(h => h.eventId && h.status === 'active' &&
    h.athletes.some(a => a.waves.some(w => !w.id && w.n != null && w.score == null)));
  if (missing.length) pool(missing, 2, async heat => {
    const details = await loadHeat(heat.eventId, heat.id);
    if (state.live !== live) return;
    if (fillWaveIds(heat, details.heat)) {
      publishLive([]);
      refreshJudges(true);
    }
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

async function loop() {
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
  setTimeout(loop, delay);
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
const clients = new Set();

function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) return i.address;
  }
  return 'localhost';
}
const tvUrl = () => (CONFIG.publicUrl
  ? `${CONFIG.publicUrl.replace(/\/$/, '')}/tv`
  : `http://${lanIp()}:${CONFIG.port}/tv`);
const localTv = !process.env.RENDER && !process.env.RENDER_EXTERNAL_URL;

function snapshot() {
  const video = {};
  for (const [lang, v] of Object.entries(videoResolved)) {
    video[lang] = { ...v, matchesEvent: matchesEvent(v.title, state.event?.name) };
  }
  const data = { ...state, video, wslVideo, pollMs: CONFIG.pollMs, tvUrl: tvUrl(), localTv };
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
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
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
  setTimeout(refreshNextCall, 30000);
}

setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25_000);

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp' };
const json = (res, code, data) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(data));
};

const tv = localTv ? tvService(CONFIG.port) : null;
const server = http.createServer(async (req, res) => {
  if (!URL.canParse(req.url, 'http://x')) return res.writeHead(400).end();
  const { pathname, searchParams } = new URL(req.url, 'http://x');

  if (pathname === '/healthz') return json(res, 200, { ok: true });

  if (pathname === '/api/tvs' || pathname === '/api/tvs/open') {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    if (!tv || !localRequest(req)) return res.writeHead(403).end('{}');
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
      if (pathname === '/api/tvs') return res.end(JSON.stringify(await tv.list()));
      await tv.open(searchParams.get('id'), searchParams.get('language'), controller.signal);
      return res.end('{"sent":true}');
    } catch (error) {
      const message = pathname === '/api/tvs' ? 'Não foi possível buscar TVs na rede local.' : error.message;
      return res.writeHead(502).end(JSON.stringify({ error: message }));
    }
  }

  if (pathname === '/api/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive', 'Access-Control-Allow-Origin': '*',
    });
    res.write(`retry: 3000\nevent: state\ndata: ${JSON.stringify(snapshot())}\n\n`);
    res.write(`event: next-call\ndata: ${JSON.stringify(callSnapshot())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (pathname === '/api/state') return json(res, 200, snapshot());
  if (pathname === '/api/next-call') {
    res.setHeader('Cache-Control', 'no-store');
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
    const url = new URL(tvUrl());
    const language = searchParams.get('language');
    if (['pt', 'en'].includes(language)) url.searchParams.set('language', language);
    const svg = await QRCode.toString(url.href, { type: 'svg', margin: 1 });
    res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' });
    res.end(svg);
    return;
  }

  const page = pathname === '/' || pathname === '/tv' ? 'index.html' : path.normalize(pathname);
  const file = path.join(__dirname, 'public', page);
  if (!file.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403).end(); return; }
  try {
    const body = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
});

await loadCache();
server.listen(CONFIG.port, () => {
  console.log(`surf-live em http://localhost:${CONFIG.port}`);
  console.log(`fonte: ${CONFIG.eventUrl} (a cada ${CONFIG.pollMs / 1000}s)`);
  loop();
  setInterval(() => {
    if (clients.size && Date.now() - lastLiveCheck < Math.max(60000, CONFIG.pollMs * 2)) refreshJudges(true);
  }, 3000);
  refreshNextCall();
  refreshVideos();
  setInterval(refreshVideos, 120_000);
});
