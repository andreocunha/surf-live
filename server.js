import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { localRequest, tvService } from './lib/tv.js';
import { handleApi, initLocal } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3000);
const localTv = !process.env.RENDER && !process.env.RENDER_EXTERNAL_URL;
await initLocal(port, localTv);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp' };
const tv = localTv ? tvService(port) : null;
const server = http.createServer(async (req, res) => {
  if (!URL.canParse(req.url, 'http://x')) return res.writeHead(400).end();
  const { pathname, searchParams } = new URL(req.url, 'http://x');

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

  if (pathname === '/healthz' || pathname.startsWith('/api/')) {
    return handleApi(req, res, pathname, searchParams);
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

server.listen(port, () => console.log(`surf-live em http://localhost:${port}`));
