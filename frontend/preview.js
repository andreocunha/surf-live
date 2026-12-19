// Local preview of the same static files that go to the CDN.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const port = Number(process.env.PORT || 3000);
const types = {html:'text/html', js:'text/javascript', css:'text/css', webp:'image/webp'};
createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const file = path === '/' || path === '/tv' ? 'index.html' : path.slice(1);
  if (!/^[\w.-]+$/.test(file) || file.startsWith('.')) return res.writeHead(404).end();
  try {
    const body = await readFile(new URL('../dist/' + file, import.meta.url));
    res.writeHead(200, { 'Content-Type': types[file.split('.').pop()] || 'application/json' });
    res.end(body);
  } catch { res.writeHead(404).end(); }
}).listen(port, () => console.log('SurfLive estático em http://localhost:' + port));
