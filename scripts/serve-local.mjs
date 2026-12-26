import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer, request as requestHttp, STATUS_CODES } from 'node:http';
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

function readPort(name, defaultPort) {
  const value = process.env[name] ?? String(defaultPort);
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error(`${name} must be a port between 1 and 65535`);
  }
  return Number(value);
}

const host = '127.0.0.1';
const port = readPort('LOCAL_WEB_PORT', 3347);
const gatewayPort = readPort('LOCAL_GATEWAY_PORT', 3001);
if (port === gatewayPort) throw new Error('The web server and gateway must use different ports');

const authority = `${host}:${port}`;
const origin = `http://${authority}`;
const gatewayAuthority = `${host}:${gatewayPort}`;
const projectDirectory = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const exportDirectory = await realpath(resolve(projectDirectory, 'out'));
if (relative(projectDirectory, exportDirectory).toLowerCase() !== 'out') {
  throw new Error('out must resolve to the project’s export directory');
}

const securityHeaders = {
  'content-security-policy': [
    "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", "font-src 'self' data:", "media-src 'self' blob: data:",
    `connect-src 'self' ws://${authority}`, "frame-src 'self'", "frame-ancestors 'self'",
    "object-src 'none'", "base-uri 'self'", "form-action 'self'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'same-origin',
  'permissions-policy': 'microphone=(self), camera=(self)',
  'cache-control': 'no-store',
};

const mime = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wasm': 'application/wasm', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4',
}));

const mobilePage = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>原版手机预览 · 念念有路</title>
    <style>
      * { box-sizing: border-box; }
      html { background: #f5f2ed; color: #53504b; }
      body {
        display: grid;
        min-height: 100vh;
        min-height: 100dvh;
        margin: 0;
        padding: 12px 0;
        place-items: center;
        font: 13px/20px system-ui, sans-serif;
      }
      main { display: grid; width: min(390px, 100%); gap: 10px; }
      p { margin: 0; text-align: center; }
      iframe {
        display: block;
        width: 100%;
        height: min(844px, calc(100vh - 54px));
        height: min(844px, calc(100dvh - 54px));
        border: 0;
        background: #fdf9f3;
        box-shadow: 0 0 0 1px #ded8d1;
      }
      @media (min-width: 430px) {
        iframe { border-radius: 16px; box-shadow: 0 8px 35px #3a302219, 0 0 0 1px #ded8d1; }
      }
    </style>
  </head>
  <body>
    <main>
      <p>本机联调 · 使用本地账号</p>
      <iframe src="/" title="原版手机页面" allow="microphone 'self'; camera 'self'"></iframe>
    </main>
  </body>
</html>`;

const apiMethods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const hopByHop = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

function send(request, response, status, type, body) {
  response.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
  response.end(request.method === 'HEAD' ? undefined : body);
}

function sendError(request, response, status, message) {
  send(request, response, status, mime.get('.txt'), message);
}

function validateClient(request, allowPublicNavigation = false) {
  if (request.headers.host !== authority || request.headersDistinct.host?.length !== 1) {
    return { status: 400, message: 'Invalid host' };
  }
  if (allowPublicNavigation && request.method === 'GET'
      && request.headers['sec-fetch-mode'] === 'navigate' && request.headers['sec-fetch-dest'] === 'document'
      && ['/', '/mobile', '/write', '/home'].includes(request.url.split('?', 1)[0])) {
    return null;
  }
  const { origin: clientOrigin, 'sec-fetch-site': fetchSite, referer } = request.headers;
  if ((clientOrigin !== undefined && clientOrigin !== origin)
      || (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none')
      || (referer !== undefined && !referer.startsWith(`${origin}/`))) {
    return { status: 403, message: 'Cross-origin request denied' };
  }
  return null;
}

function readTarget(url) {
  const separator = url.indexOf('?');
  const pathname = separator < 0 ? url : url.slice(0, separator);
  const decoded = decodeURIComponent(pathname);
  if (!pathname.startsWith('/') || pathname.includes('//') || decoded.startsWith('//')
      || /[#\u0000-\u0020\u007f]/.test(url) || /[\\\u0000-\u001f\u007f]/.test(decoded)
      || decoded.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw new Error('Invalid path');
  }
  return { pathname, decoded, search: separator < 0 ? '' : url.slice(separator + 1) };
}

function isPrivateApi(path, method) {
  const route = path.toLowerCase();
  if (/^\/api\/(?:v\d+\/)?(?:admin|internal|ops|test|webhooks)(?:\/|$)/.test(route)
      || /^\/api\/v1\/im\/webhook(?:\/|$)/.test(route)) return true;
  if (!/^\/api\/v1\/releases(?:\/|$)/.test(route)) return false;
  const readOnlyRoute = route === '/api/v1/releases/check' || route.startsWith('/api/v1/releases/bundles/');
  return !readOnlyRoute || !['GET', 'HEAD', 'OPTIONS'].includes(method);
}

function isPrivatePage(route) {
  return /^(?:admin|internal|ops)(?:[./]|$)/i.test(route);
}

function safeFileSegments(segments) {
  const deviceName = /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?: *\.| *$)/i;
  return segments.every((segment) => !segment.startsWith('.') && !/[. ]$/.test(segment)
    && !/[<>:"|?*#\\]/.test(segment) && !deviceName.test(segment));
}

async function findFile(candidates) {
  for (const candidate of candidates) {
    try {
      const path = await realpath(resolve(exportDirectory, candidate));
      const difference = relative(exportDirectory, path);
      if (!difference || difference === '..' || difference.startsWith(`..${sep}`) || isAbsolute(difference)) continue;
      const segments = difference.split(sep);
      if (!safeFileSegments(segments) || isPrivatePage(segments.join('/'))) continue;
      const info = await stat(path);
      if (info.isFile()) return { path, size: info.size };
    } catch (cause) {
      if (!['ENOENT', 'ENOTDIR', 'EINVAL', 'EPERM', 'ELOOP'].includes(cause.code)) throw cause;
    }
  }
  return null;
}

function headerTokens(value = '') {
  return value.toLowerCase().split(',').map((token) => token.trim());
}

function endToEndHeaders(headers) {
  const excluded = new Set([...hopByHop, ...headerTokens(headers.connection)]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !excluded.has(name)));
}

function requestHeaders(request) {
  const headers = endToEndHeaders(request.headers);
  for (const name of Object.keys(headers)) {
    if (name === 'forwarded' || name.startsWith('x-forwarded-') || name === 'expect') delete headers[name];
  }
  headers.host = gatewayAuthority;
  return headers;
}

function responseHeaders(response) {
  const headers = endToEndHeaders(response.headers);
  for (const name of Object.keys(headers)) {
    if (name.startsWith('access-control-')) delete headers[name];
  }
  return { ...headers, ...securityHeaders };
}

function openGateway(request, headers) {
  return requestHttp({ hostname: host, port: gatewayPort, path: request.url, method: request.method, headers });
}

function proxyHttp(request, response) {
  const headers = requestHeaders(request);
  if (request.headers['transfer-encoding']) headers['transfer-encoding'] = request.headers['transfer-encoding'];
  const upstream = openGateway(request, headers);
  function gatewayFailed() {
    if (response.destroyed) return;
    if (response.headersSent) response.destroy();
    else sendError(request, response, 502, 'Local gateway unavailable');
  }

  upstream.on('error', gatewayFailed);
  upstream.setTimeout(600_000, () => upstream.destroy(new Error('Gateway request timed out')));
  upstream.on('response', (gatewayResponse) => {
    gatewayResponse.on('error', gatewayFailed);
    response.on('close', () => {
      if (!response.writableFinished) gatewayResponse.destroy();
    });
    response.writeHead(gatewayResponse.statusCode, gatewayResponse.statusMessage, responseHeaders(gatewayResponse));
    gatewayResponse.pipe(response);
  });
  request.on('error', () => upstream.destroy());
  response.on('close', () => {
    if (!response.writableFinished) upstream.destroy();
  });
  request.pipe(upstream);
}

async function handle(request, response) {
  for (const [name, value] of Object.entries(securityHeaders)) response.setHeader(name, value);
  const denial = validateClient(request, true);
  if (denial) return sendError(request, response, denial.status, denial.message);

  let target;
  try {
    target = readTarget(request.url);
  } catch {
    return sendError(request, response, 400, 'Invalid path');
  }

  if (target.pathname === '/health' || /^\/api\/.+/.test(target.pathname)) {
    if (isPrivateApi(target.decoded, request.method)) return sendError(request, response, 404, 'Not found');
    if (!apiMethods.includes(request.method)) {
      response.setHeader('Allow', apiMethods.join(', '));
      return sendError(request, response, 405, 'Method not allowed');
    }
    return proxyHttp(request, response);
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    return sendError(request, response, 405, 'Method not allowed');
  }

  const segments = target.decoded.split('/').filter(Boolean);
  if (/%2f/i.test(target.pathname) || !safeFileSegments(segments)) {
    return sendError(request, response, 400, 'Invalid path');
  }
  const route = segments.join('/');
  if (/^(?:api|health|mcp)(?:[./]|$)/i.test(route) || isPrivatePage(route)) {
    return sendError(request, response, 404, 'Not found');
  }
  if (route === 'mobile') return send(request, response, 200, mime.get('.html'), mobilePage);

  const flight = request.headers.rsc === '1' || new URLSearchParams(target.search).has('_rsc');
  const candidates = route ? [route, `${route}.html`, `${route}/index.html`] : ['index.html'];
  if (flight && !extname(route)) candidates.unshift(route ? `${route}.txt` : 'index.txt');
  const file = await findFile(candidates);
  if (!file) return sendError(request, response, 404, 'Not found');

  const suffix = extname(file.path).toLowerCase();
  const contentType = suffix === '.txt' && (flight || basename(file.path).startsWith('__next.'))
    ? 'text/x-component; charset=utf-8' : mime.get(suffix) ?? 'application/octet-stream';
  response.writeHead(200, { 'Content-Type': contentType, 'Content-Length': file.size, Vary: 'RSC' });
  if (request.method === 'HEAD') return response.end();
  const stream = createReadStream(file.path);
  stream.on('error', () => response.destroy());
  response.on('close', () => stream.destroy());
  stream.pipe(response);
}

function writeSocketHeaders(socket, status, reason, headers) {
  const lines = [`HTTP/1.1 ${status} ${reason}`];
  for (const [name, value] of Object.entries(headers)) {
    for (const entry of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${entry}`);
  }
  socket.write(`${lines.join('\r\n')}\r\n\r\n`, 'latin1');
}

function rejectUpgrade(socket, status, message) {
  writeSocketHeaders(socket, status, STATUS_CODES[status], {
    ...securityHeaders,
    'content-type': mime.get('.txt'),
    'content-length': Buffer.byteLength(message),
    connection: 'close',
  });
  socket.end(message);
}

function proxyWebSocket(request, socket, head) {
  const headers = { ...requestHeaders(request), connection: 'Upgrade', upgrade: 'websocket' };
  const upstream = openGateway(request, headers);
  let responded = false;
  const timeout = setTimeout(() => upstream.destroy(new Error('Gateway upgrade timed out')), 10_000);
  socket.once('close', () => {
    clearTimeout(timeout);
    if (!responded) upstream.destroy();
  });
  upstream.once('error', () => {
    clearTimeout(timeout);
    if (socket.destroyed) return;
    if (responded) socket.destroy();
    else rejectUpgrade(socket, 502, 'Local gateway unavailable');
  });
  upstream.once('response', (gatewayResponse) => {
    clearTimeout(timeout);
    responded = true;
    socket.once('close', () => gatewayResponse.destroy());
    gatewayResponse.once('error', () => socket.destroy());
    writeSocketHeaders(socket, gatewayResponse.statusCode, gatewayResponse.statusMessage, {
      ...responseHeaders(gatewayResponse), connection: 'close',
    });
    gatewayResponse.pipe(socket);
  });
  upstream.once('upgrade', (gatewayResponse, gatewaySocket, gatewayHead) => {
    clearTimeout(timeout);
    responded = true;
    gatewaySocket.on('error', () => socket.destroy());
    if (socket.destroyed || gatewayResponse.headers.upgrade?.toLowerCase() !== 'websocket') {
      gatewaySocket.destroy();
      if (!socket.destroyed) rejectUpgrade(socket, 502, 'Invalid gateway upgrade');
      return;
    }

    socket.setTimeout(0);
    gatewaySocket.setTimeout(0);
    socket.once('close', (hadError) => hadError ? gatewaySocket.destroy() : gatewaySocket.destroySoon());
    gatewaySocket.once('close', (hadError) => hadError ? socket.destroy() : socket.destroySoon());
    writeSocketHeaders(socket, gatewayResponse.statusCode, gatewayResponse.statusMessage, {
      ...responseHeaders(gatewayResponse), connection: 'Upgrade', upgrade: 'websocket',
    });
    if (gatewayHead.length) gatewaySocket.unshift(gatewayHead);
    if (head.length) socket.unshift(head);
    gatewaySocket.pipe(socket);
    socket.pipe(gatewaySocket);
  });
  upstream.end();
}

const server = createServer((request, response) => {
  handle(request, response).catch((cause) => {
    console.error('Local web server error:', cause.code ?? cause.name);
    if (response.headersSent) response.destroy();
    else sendError(request, response, 500, 'Local web server error');
  });
});

server.on('upgrade', (request, socket, head) => {
  socket.on('error', () => socket.destroy());
  const denial = validateClient(request);
  if (denial) return rejectUpgrade(socket, denial.status, denial.message);

  let target;
  try {
    target = readTarget(request.url);
  } catch {
    return rejectUpgrade(socket, 400, 'Invalid path');
  }
  if (target.pathname !== '/') return rejectUpgrade(socket, 404, 'Not found');
  if (request.method !== 'GET' || request.headers.upgrade?.toLowerCase() !== 'websocket'
      || !headerTokens(request.headers.connection).includes('upgrade') || request.headers['transfer-encoding']
      || (request.headers['content-length'] !== undefined && request.headers['content-length'] !== '0')) {
    return rejectUpgrade(socket, 400, 'Invalid WebSocket upgrade');
  }
  socket.pause();
  proxyWebSocket(request, socket, head);
});

server.on('connect', (_request, socket) => {
  socket.on('error', () => socket.destroy());
  rejectUpgrade(socket, 405, 'Method not allowed');
});

server.listen(port, host, () => {
  console.log(`Original export: ${origin}/`);
  console.log(`Mobile preview: ${origin}/mobile`);
  console.log(`Local gateway: http://${gatewayAuthority}`);
});
