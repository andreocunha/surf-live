import { breakState, monitorPlaylist } from './breaks.js';

// Older versions of the running scores service don't include wslVideo yet.
// These IDs are scoped to the Day 2 post, never to the WSL channel in general.
const PIPE_DAY_2 = { pt: '360001', en: '360000' };

export function videoSource(state, lang, params) {
  const yt = state?.video?.[lang];
  const override = params.get('yt_' + lang);
  const youtube = override || (yt?.id && (yt.live === null || (yt.live && yt.matchesEvent)) ? yt.id : null);
  const post = state?.event?.url;
  const legacy = !state?.wslVideo && /^https:\/\/www\.worldsurfleague\.com\/posts\/557335\//.test(post);
  const id = legacy ? PIPE_DAY_2[lang] : state?.wslVideo?.[lang];
  return {
    wsl: override || yt?.live === null ? null : id,
    youtube,
    title: override ? null : yt?.title,
  };
}

export async function streamUrl(id, signal) {
  if (!/^\d+$/.test(id)) throw new Error('Vídeo inválido');
  const url = new URL('https://api.worldsurfleague.com/v1/video/publishpoint');
  url.search = new URLSearchParams({ appKey: 'fmproduction', providerCode: 'aws', providerVideoId: id });
  const response = await fetch(url, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('WSL HTTP ' + response.status);
  const data = await response.json();
  const src = new URL(data.videoPublishPoints?.aws?.[id]);
  if (src.protocol !== 'https:' || !src.pathname.endsWith('.m3u8')) throw new Error('Transmissão indisponível');
  return src.href;
}

// Skip scheduled HLS interstitial assets. Segments in the actual broadcast
// stay intact, including replays and anything mixed into the program feed.
export function playbackOptions() {
  return {
    interstitialsController: null,
    enableInterstitialPlayback: false,
    progressive: true,
    fetchSetup: (context, init) => new Request(context.url, { ...init, cache: 'no-store' }),
    // Keep enough history for the 15s replay. Discard distant ranges left
    // by seeks, even if the playlist covers several hours of competition.
    backBufferLength: 24,
    maxBufferLength: 12,
    maxMaxBufferLength: 24,
    maxBufferSize: 16_000_000,
    frontBufferFlushThreshold: 24,
    capLevelToPlayerSize: true,
  };
}

export function bindBuffering(video, hls, signal) {
  // Leave playlist updates running so a long pause doesn't freeze the live edge.
  video.addEventListener('pause', () => hls.pauseBuffering(), { signal });
  video.addEventListener('play', () => hls.resumeBuffering(), { signal });
}

// Only seek within the current playable window. Live playlists may be short.
export function replayTarget(video, live = false) {
  const ranges = video.seekable;
  if (!ranges.length) return null;
  const i = ranges.length - 1;
  const start = ranges.start(i);
  const end = ranges.end(i);
  if (end <= start) return null;
  if (live) return Math.max(start, end - 2);
  if (video.currentTime <= start + 0.5) return null;
  return Math.max(start, video.currentTime - 15);
}

// Each language selection owns its fetch, media element and HLS session.
export function playWsl(video, id, ready, failed, onBreak, onBlocked) {
  const controller = new AbortController();
  const { signal } = controller;
  let hls;
  const fail = () => {
    if (!signal.aborted) failed();
  };
  const timer = setTimeout(fail, 25000);
  video.addEventListener('loadeddata', () => {
    clearTimeout(timer);
    ready();
  }, { once: true, signal });
  video.addEventListener('error', fail, { signal });

  async function start() {
    const src = await streamUrl(id, signal);
    if (signal.aborted) return;
    const native = video.canPlayType('application/vnd.apple.mpegurl');
    // Keep native HLS for Safari's AirPlay picker. Other browsers may
    // report native HLS support too, but prefer the configurable player.
    const airplay = native && typeof video.webkitShowPlaybackTargetPicker === 'function';
    const Hls = airplay ? null : await import('https://cdn.jsdelivr.net/npm/hls.js@1.6.13/dist/hls.mjs')
      .then(module => module.default).catch(() => null);
    if (signal.aborted) return;
    if (Hls?.isSupported()) {
      hls = new Hls(playbackOptions());
      bindBuffering(video, hls, signal);
      hls.on(Hls.Events.ERROR, (_, error) => { if (error.fatal) fail(); });
      if (onBreak) hls.on(Hls.Events.LEVEL_LOADED, (_, { details }) => {
        if (!details.live || !details.m3u8 || !details.url) return;
        // Let the HLS event finish before the app can destroy this instance.
        queueMicrotask(() => {
          if (!signal.aborted) onBreak(breakState(details.m3u8), details.url);
        });
      });
      hls.loadSource(src);
      hls.attachMedia(video);
    } else if (native) {
      video.src = src;
      if (onBreak) signal.addEventListener('abort', monitorPlaylist(src, onBreak), { once: true });
    } else {
      throw new Error('HLS indisponível');
    }
    video.play().catch(error => {
      if (signal.aborted || error.name !== 'NotAllowedError') return;
      // Waiting for a gesture isn't a timeout or a stream failure.
      clearTimeout(timer);
      onBlocked?.();
    });
  }
  start().catch(fail);
  return () => {
    clearTimeout(timer);
    controller.abort();
    hls?.destroy();
    video.pause();
    video.removeAttribute('src');
    video.load();
  };
}
