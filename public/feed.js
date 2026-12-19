// Only used by the optional Node server. The static build supplies its own feed.
export const localTv = true;
export const qrImage = (url, lang) => '/api/tv-qr.svg?language=' + lang;
export function selectRound() {}
export async function getHeat(eventId, id) {
  const r = await fetch(`/api/heat?event=${encodeURIComponent(eventId)}&id=${encodeURIComponent(id)}`);
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || r.status);
  return d;
}

export function connect(handlers) {
  const es = new EventSource('/api/stream');
  let originalFeed;
  let originalState;
  const listen = (source, event, callback) =>
    source.addEventListener(event, e => callback(JSON.parse(e.data)));
  const judges = source => listen(source, 'judges', data => {
    if ((originalState ? originalFeed : es) === source) handlers.judges(data);
  });
  judges(es);
  listen(es, 'next-call', handlers.nextCall);
  listen(es, 'waves', handlers.waves);
  listen(es, 'status', data => { if (data.error) handlers.error(); });
  es.addEventListener('open', handlers.open);
  es.addEventListener('error', handlers.error);
  listen(es, 'state', next => {
    // A second launcher can still use the original instance's scores.
    if (location.port === '3457' && next.event?.url && (next.saved || (!next.events.length && !next.event.name))) {
      if (!originalFeed) {
        const url = new URL('/api/stream', location.origin);
        url.port = '3456';
        originalFeed = new EventSource(url);
        judges(originalFeed);
        listen(originalFeed, 'state', data => {
          if (data.event?.url !== next.event.url || !data.events?.length || data.saved) return;
          originalState = { ...data, tvUrl: next.tvUrl };
          handlers.state(originalState);
        });
        originalFeed.onerror = () => { if (originalState) handlers.error(); };
      }
      if (originalState) return;
    } else {
      originalFeed?.close();
      originalFeed = originalState = null;
    }
    handlers.state(next);
  });
}

export async function tvApi(path, signal) {
  const res = await fetch('/api/tvs' + path, { method: 'POST', signal, headers: { 'X-Surf-TV': '1' } });
  if (res.status === 404) {
    // An older server can still be streaming the scores on the original port.
    if (!path && location.port === '3456') {
      const updated = new URL(location.href);
      updated.port = '3457';
      updated.hash = 'ver-na-tv';
      const state = await fetch(new URL('/api/state', updated), {
        signal: AbortSignal.timeout(1800), credentials: 'omit', redirect: 'error',
      }).then(r => r.ok && r.json()).catch(() => null);
      if (state?.wslVideo && !signal.aborted) {
        location.replace(updated);
        return [];
      }
    }
    throw new Error('Esta aba usa a versão antiga. No Mac, abra “Abrir Surf.command” na pasta do projeto e use a nova aba.');
  }
  if (res.status === 403) throw new Error('Abra o app pela rede local para buscar TVs Samsung.');
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Não foi possível conectar à TV.');
  return data;
}
