import QRCode from 'qrcode';

export const localTv = false;
export const tvApi = async () => [];
export async function qrImage(url) {
  const svg = await QRCode.toString(url, {type:'svg', margin:2});
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

let worker;
let latest;
let choice;
const historyKey = id => 'surf:' + SURF_CONFIG.eventUrl + ':' + id;
function saveHeat(heat) {
  const judges = {};
  for (const athlete of heat.athletes) for (const wave of athlete.waves) {
    if (latest.judges[wave.id]) judges[wave.id] = latest.judges[wave.id];
  }
  try { localStorage.setItem(historyKey(heat.id), JSON.stringify({heat, judges})); } catch {}
}

export async function getHeat(eventId, id) {
  const active = latest.live.find(h => h.id === id);
  const card = latest.events.find(e => e.id === eventId)?.rounds.flatMap(r => r.heats).find(h => h.id === id);
  const result = {meta:[], stats:[], judges:{}, name:card?.name || active?.name};
  if (active) return {...result, heat:active, judges:latest.judges};
  if (!card) throw new Error('Bateria indisponível');
  let saved;
  try { saved = JSON.parse(localStorage.getItem(historyKey(id))); } catch {}
  if (card.status === 'over' && saved?.heat?.id === id && saved.heat.eventId === eventId) {
    const athletes = card.athletes.map(a => {
      const old = saved.heat.athletes.find(b => b.id === a.id);
      if (!old || old.total !== a.total) return a;
      return {...a, name:old.name || a.name, counted:old.counted, waves:old.waves.filter(w => w.score != null)};
    });
    return {...result, heat:{...card, athletes}, judges:saved.judges, partial:true};
  }
  return {...result, heat:card, partial:card.status === 'over'};
}

export function selectRound(eventId, roundId) {
  if (choice?.eventId === eventId && choice.roundId === roundId) return;
  choice = {type:'select', eventId, roundId};
  worker?.postMessage(choice);
}

export function connect(handlers) {
  worker = new Worker(new URL('./worker.js', import.meta.url));
  worker.onerror = handlers.error;
  worker.onmessage = ({data:{type, data}}) => {
    if (type === 'state') {
      // Preserve confirmed panels while the page resumes from the background.
      if (latest) {
        data.wslVideo = {...latest.wslVideo, ...data.wslVideo};
        for (const heat of data.live) {
          const before = latest.live.find(h => h.id === heat.id);
          if (!before) continue;
          const scores = new Map(before.athletes.flatMap(a => a.waves.map(w => [w.id, w.score])));
          for (const a of heat.athletes) for (const w of a.waves) {
            if (w.id && scores.get(w.id) === w.score && latest.judges[w.id]) {
              data.judges[w.id] ??= latest.judges[w.id];
            }
          }
        }
      }
      latest = data;
      for (const heat of latest.live) saveHeat(heat);
    }
    if (type === 'judges' && latest) {
      latest.judges[data.waveId] = data.judges;
      for (const heat of latest.live) saveHeat(heat);
    }
    handlers[type]?.(data);
  };
  let running = false;
  function sync() {
    const video = document.querySelector('video');
    const visible = !document.hidden || (video && !video.paused) || document.pictureInPictureElement;
    if (running === !!visible) return;
    running = !!visible;
    worker.postMessage({type:running ? 'start' : 'stop'});
  }
  document.addEventListener('visibilitychange', sync);
  document.addEventListener('playing', sync, true);
  document.addEventListener('pause', sync, true);
  window.addEventListener('pagehide', () => {
    running = false;
    worker.postMessage({type:'stop'});
  });
  window.addEventListener('pageshow', sync);
  sync();
}
