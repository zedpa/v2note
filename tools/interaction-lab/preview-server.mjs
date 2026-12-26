import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('../../out/', import.meta.url));
const fixture = (await readFile(new URL('./preview-fixture.js', import.meta.url), 'utf8'))
  .replace(/<\/script/gi, '<\\/script');
const headers = {
  'Content-Security-Policy': [
    "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", "font-src 'self' data:", "media-src 'self' blob: data:",
    "connect-src 'self'", "worker-src 'self'", "frame-src 'self'", "frame-ancestors 'self'",
    "object-src 'none'", "base-uri 'none'", "form-action 'none'",
  ].join('; '),
  'Permissions-Policy': 'microphone=(), camera=(), display-capture=(), geolocation=(), payment=(), usb=(), serial=(), gamepad=()',
};
const mime = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8',
  '.txt': 'text/x-component; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
}));
const publicAssets = new Set([
  'lulu-logo.png', 'slogon.png', 'placeholder.svg', 'placeholder-logo.svg', 'worklets/pcm-processor.js',
]);

export function safeRoute(path) {
  const decoded = decodeURIComponent(path);
  const devices = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
  if (!decoded.startsWith('/') || decoded.includes('//') || /[\\:%?#\u0000-\u001f\u007f]/.test(decoded)) {
    throw new Error('Invalid path');
  }
  const parts = decoded.split('/').filter(Boolean);
  if (parts.some((part) => part.startsWith('.') || /[. ]$/.test(part) || devices.test(part))) {
    throw new Error('Invalid path');
  }
  return parts.join('/');
}

async function find(root, name) {
  try {
    const path = await realpath(resolve(root, name));
    const descendants = relative(root, path);
    if (!descendants || descendants === '..' || descendants.startsWith(`..${sep}`) || isAbsolute(descendants)) return null;
    return (await stat(path)).isFile() ? path : null;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EINVAL', 'EPERM'].includes(error.code)) return null;
    throw error;
  }
}

async function previewFile(root, route, flight) {
  if (!route || /^([\w-]+\/)*[\w-]+(?:\.html)?$/.test(route)) {
    const page = route.replace(/\.html$/, '') || 'index';
    const payload = await find(root, `${page}.txt`);
    if (flight) return payload;
    if (payload || page === '404') return find(root, `${page}.html`);
  }
  if (/(?:^|\/)__next\.[\w.-]+(?:\/[\w.-]+)*\.txt$/.test(route)) return find(root, route);
  if (/^[\w/-]+\.txt$/.test(route) && await find(root, route.replace(/\.txt$/, '.html'))) return find(root, route);
  const suffix = extname(route);
  if (publicAssets.has(route)
    || (route.startsWith('_next/static/') && mime.has(suffix) && suffix !== '.html' && suffix !== '.txt')
    || (route.startsWith('fonts/') && ['.woff2', '.woff', '.ttf'].includes(suffix))) return find(root, route);
  return null;
}

function uniqueMatch(source, pattern) {
  const [match, second] = source.matchAll(pattern);
  return second ? null : match;
}

function instrumentOverlay(source) {
  // Locate stable component callbacks and the chat-return event in the compiled
  // page. Capture local names from this build and require the anchors to agree.
  const anchor = uniqueMatch(source, /let [\w$]+=\(0,([\w$]+)\.useCallback\)\(\(([\w$]+),[\w$]+\)=>\{([\w$]+)\(\2\)\},\[\]\),[\w$]+=\(0,\1\.useCallback\)\(\(\)=>\{\3\(null\),window\.dispatchEvent\(new Event\("ai-window:chat-return"\)\)\},\[\]\)/g);
  if (!anchor) return null;
  const sidebar = uniqueMatch(source, /onClose:\(\)=>\{?([\w$]+)\(!1\)\}?,onViewProfile:\(\)=>([\w$]+)\("user-settings"\),onViewBriefing:/g);
  const goal = uniqueMatch(source, /onViewGoal:([\w$]+)=>\{([\w$]+)\(\1\),([\w$]+)\("goal-detail"\)\},onViewProject:[\w$]+=>/g);
  const tab = uniqueMatch(source, /\[[\w$]+,([\w$]+)\]=\(0,[\w$]+\.useState\)\(\(\)=>localStorage\.getItem\("v2note:activeTab"\)\|\|"diary"\)/g);
  const chat = uniqueMatch(source.slice(anchor.index), /onOpenCommandChat:([\w$]+),onOpenSkillChat:[\w$]+,commandContext:/g);
  const auth = uniqueMatch(source, /onSwitchToRegister:\(\)=>\{[\w$]+\(\),([\w$]+)\("register"\)\},onForgotPassword:/g);
  if (!sidebar || !goal || !tab || !chat || !auth || anchor[3] !== sidebar[2] || anchor[3] !== goal[3]) return null;
  const [, react, , setOverlay] = anchor;
  const [, setSidebar] = sidebar;
  const [, , selectGoal] = goal;
  const [, setTab] = tab;
  const [, openChat] = chat;
  const [, setAuth] = auth;

  const bridge = `
    (0,${react}.useEffect)(()=>{
      if(window.__labAuthMode)${setAuth}(window.__labAuthMode);
      return window.__labRegisterOverlay?.((name)=>{
        if(name==="login"||name==="register"||name==="forgot-password"){${setAuth}(name);return true}
        if(name==="sidebar"){${setSidebar}(!0);return true}
        ${setSidebar}(!1);
        if(name==="timeline"||name==="todo"){${setOverlay}(null);${setTab}(name==="timeline"?"diary":name);return true}
        if(name==="goal-detail"||name==="project-detail")${selectGoal}(name==="goal-detail"?"sample-goal":"sample-project");
        if(name==="chat"){${openChat}(void 0);return true}
        ${setOverlay}(name);return true
      });
    },[]);
  `;
  return source.slice(0, anchor.index) + bridge + source.slice(anchor.index);
}

export async function previewResponse(route, flight) {
  const root = await realpath(out);
  const path = await previewFile(root, route, flight);
  if (!path) return null;
  const suffix = extname(path);
  const type = mime.get(suffix);
  let body = await readFile(path);
  if (suffix === '.html') {
    const source = body.toString('utf8');
    const head = /<head(?:\s[^>]*)?>/i;
    if (!head.test(source)) throw new Error('Cannot isolate exported page without a head');
    body = source.replace(head, (opening) => `${opening}<script>${fixture}</script>`);
  } else if (/^_next\/static\/chunks\/app\/page-[a-f0-9]+\.js$/.test(route)) {
    const source = body.toString('utf8');
    body = instrumentOverlay(source)
      ?? `globalThis.__labReportBridge?.('unsupported-build');\n${source}`;
  }
  return { type, body, headers };
}
