import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, relative, resolve, sep, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import shareHandler from './api/share.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const rootFiles = new Set(['index.html', 'styles.css', 'revamp.css', 'app.js', 'ambient.js', 'pdf-export.js', 'site.webmanifest', 'vendor/three.module.js', 'vendor/three.core.js']);
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json; charset=utf-8' };
const server = createServer(async (req, res) => {
  const requestUrl = new URL(req.url, 'http://localhost');
  if (requestUrl.pathname === '/api/share') {
    req.query = Object.fromEntries(requestUrl.searchParams);
    await shareHandler(req, res);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end('Method not allowed');
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Bad request');
    return;
  }

  const route = pathname === '/' || /^\/s\/[A-Za-z0-9_-]{22}$/.test(pathname) ? 'index.html' : pathname.replace(/^\//, '');
  const target = resolve(root, route);
  const rel = relative(root, target);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  const isAllowed = rootFiles.has(route) || route.startsWith('assets/') && !route.split('/').some(part => !part || part === '.' || part === '..');
  if (!isAllowed) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
    return;
  }

  try {
    const body = await readFile(target);
    res.writeHead(200, {
      'Content-Type': types[extname(target)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': body.length
    });
    if (req.method === 'HEAD') res.end();
    else res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
  }
});
const port = Number(process.env.PORT) || 4173;
const host = process.env.HOST || '0.0.0.0';
server.listen(port, host, () => console.log(`MarkDesk is running at http://${host}:${port}`));
