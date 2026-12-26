import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { previewResponse, safeRoute } from './preview-server.mjs';

const host = '127.0.0.1';
const port = Number(process.env.LAB_PORT ?? 3358);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid LAB_PORT');
const authority = `${host}:${port}`;
const labFiles = new Set([
  'index.html', 'lab.css', 'lab.mjs', 'todo.mjs', 'feedback.mjs',
  'studio.html', 'studio.mjs', 'studio.css', 'catalog.mjs', 'jump.mjs', 'audition.mjs', 'concepts.mjs',
  'date-lab.html', 'date-lab.mjs', 'date-lab.css', 'date-split.mjs', 'date-split.css', 'date-dial.mjs', 'date-dial.css',
  'date-compose.mjs', 'date-compose.css', 'journal.html', 'journal.css', 'journal.mjs',
  'record.html', 'record.mjs', 'record.css',
]);
const aliases = { studio: 'studio.html', record: 'record.html', 'date-lab': 'date-lab.html', journal: 'journal.html' };
const labTypes = { html: 'text/html', css: 'text/css', mjs: 'text/javascript' };

function send(request, response, status, body, type = 'text/plain; charset=utf-8') {
  response.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
  }).end(request.method === 'HEAD' ? undefined : body);
}

async function handle(request, response) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Referrer-Policy', 'same-origin');
  if (request.headers.host !== authority) return send(request, response, 400, 'Invalid host');
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    return send(request, response, 405, 'Method not allowed');
  }
  const separator = request.url.indexOf('?');
  const path = separator < 0 ? request.url : request.url.slice(0, separator);
  if (path === '/audit') {
    const body = await readFile(new URL('../../reports/context/index.html', import.meta.url));
    return send(request, response, 200, body, 'text/html; charset=utf-8');
  }
  const query = new URLSearchParams(separator < 0 ? '' : request.url.slice(separator + 1));
  let route;
  try {
    route = safeRoute(path);
  } catch {
    return send(request, response, 400, 'Invalid path');
  }
  const flight = request.headers.rsc === '1' || query.has('_rsc');
  const lab = route ? (Object.hasOwn(aliases, route) ? aliases[route] : route)
    : query.get('preview') !== '1' && !flight ? 'index.html' : '';
  if (labFiles.has(lab)) {
    // Explicit preview of the export's index.html uses the same snapshot as /?preview=1.
    if (lab !== 'index.html' || query.get('preview') !== '1') {
      const body = await readFile(new URL(lab, import.meta.url));
      return send(request, response, 200, body, `${labTypes[lab.split('.').at(-1)]}; charset=utf-8`);
    }
  }
  const preview = await previewResponse(route, flight);
  if (!preview) return send(request, response, 404, 'Not found');
  for (const [name, value] of Object.entries(preview.headers)) response.setHeader(name, value);
  return send(request, response, 200, preview.body, preview.type);
}

const server = createServer((request, response) => {
  handle(request, response).catch((error) => {
    if (response.headersSent) return response.destroy(error);
    if (error.code === 'ENOENT') return send(request, response, 404, 'Not found');
    console.error(error);
    return send(request, response, 500, 'Preview server error');
  });
});
server.on('upgrade', (_request, socket) => socket.destroy());
server.listen(port, host, () => {
  console.log(`Interaction Lab http://${authority}/  Studio http://${authority}/studio`);
});
