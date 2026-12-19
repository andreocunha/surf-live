import { createReader } from './data.js';

let controller;
let selected;
let reader;
function start() {
  if (controller) return;
  controller = new AbortController();
  const { signal } = controller;
  function send(type, data) {
    if (!signal.aborted) postMessage({ type, data });
  }
  const current = reader = createReader(SURF_CONFIG, send, signal);
  if (selected) current.select(selected);
  async function repeat(task, interval) {
    let delay = interval;
    try { delay = await task() || interval; }
    catch {
      if (task === current.scoreboard) send('error');
    }
    if (signal.aborted) return;
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      repeat(task, interval);
    }, delay);
    const stop = () => clearTimeout(timer);
    signal.addEventListener('abort', stop, {once:true});
  }
  repeat(reader.scoreboard, 12000);
  repeat(reader.english, 300000);
  repeat(reader.nextCall, 30000);
  repeat(reader.votes, 1000);
}

self.onmessage = ({data}) => {
  if (data.type === 'start') start();
  if (data.type === 'select') {
    selected = data;
    reader?.select(data);
  }
  if (data.type === 'stop') {
    controller?.abort();
    controller = reader = null;
  }
};
