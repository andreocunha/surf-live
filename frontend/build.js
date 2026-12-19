import { build } from 'esbuild-wasm';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';

const event = new URL(process.env.WSL_URL ||
  'https://www.worldsurfleague.com/posts/557335/its-on-day-2-of-the-lexus-pipe-masters');
if (event.origin !== 'https://www.worldsurfleague.com' || !/^\/posts\/\d+\//.test(event.pathname)) {
  throw new Error('WSL_URL deve apontar para o post da transmissão na WSL.');
}
const video = {};
for (const lang of ['pt', 'en']) {
  const id = process.env['YT_' + lang.toUpperCase()];
  if (/^[\w-]{11}$/.test(id)) video[lang] = { id, live: null };
}
await rm('dist', { recursive: true, force: true });
await mkdir('dist');
await cp('public', 'dist', {recursive: true, filter: file => !file.endsWith('/feed.js')});
const options = {
  outdir: 'dist', platform: 'browser', bundle: true, target: 'es2020', minify: true,
  define: { SURF_CONFIG: JSON.stringify({ eventUrl: event.origin + event.pathname, video }) },
};
await build({ ...options, entryPoints: ['frontend/feed.js'], format: 'esm' });
await build({ ...options, entryPoints: ['frontend/worker.js'], format: 'iife', alias: { cheerio: 'cheerio/slim' } });
await writeFile('dist/healthz', JSON.stringify({ok:true}));
