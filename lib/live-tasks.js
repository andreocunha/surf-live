// A warm instance shares each in-flight job and its freshness window. A new
// instance needs no previous state. No recurring work runs without a viewer.
export function liveTask(work, interval, onError = console.warn) {
  let pending;
  let nextRun = 0;
  return function run() {
    if (pending) return pending;
    if (Date.now() < nextRun) return;
    pending = Promise.resolve().then(work).then(delay => {
      nextRun = Date.now() + (typeof delay === 'number' ? delay : interval);
    }).catch(error => {
      nextRun = Date.now() + interval;
      onError(error);
    }).finally(() => { pending = null; });
    return pending;
  };
}

export function createFeed(tick, maxAge) {
  const clients = new Set();
  let timer;
  function broadcast(event, data) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(msg);
  }

  function connect(req, res, initial) {
    return new Promise(resolve => {
      let deadline;
      function close() {
        if (!clients.delete(res)) return;
        clearTimeout(deadline);
        if (!clients.size) clearInterval(timer);
        if (!res.writableEnded && !res.destroyed) res.end();
        resolve();
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*',
      });
      clients.add(res);
      res.once('close', close);
      res.once('finish', close);
      res.once('error', close);
      req.once('error', close);
      req.once('aborted', close);
      if (maxAge) deadline = setTimeout(close, maxAge);
      res.write('retry: 1000\n\n');
      for (const [event, data] of Object.entries(initial)) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
      if (clients.size === 1) {
        tick();
        timer = setInterval(tick, 1000);
      }
    });
  }

  function keepAlive() {
    for (const res of clients) res.write(': keep-alive\n\n');
  }
  return { connect, broadcast, keepAlive, get active() { return clients.size > 0; } };
}
