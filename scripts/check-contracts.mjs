import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const cleanPath = (path) => path.replaceAll('\\', '/').replace(/^\.\//, '');
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const git = (...args) => execFileSync('git', ['-c', 'core.safecrlf=false', ...args], {
  cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
});
const sourceFile = (path, source) => ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
const printer = ts.createPrinter({ removeComments: true });

function method(node) {
  if (!node || !ts.isCallExpression(node)) return undefined;
  const access = node.expression;
  if (ts.isPropertyAccessExpression(access)) return access.name.text;
  if (ts.isElementAccessExpression(access) && ts.isStringLiteral(access.argumentExpression)) {
    return access.argumentExpression.text;
  }
  return undefined;
}

function textOf(node) {
  return node && (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) ? node.text : undefined;
}

function belongsTo(path, layers) {
  return layers.some((layer) => path.startsWith(layer + '/'));
}

function crossesLayers(path, specifier) {
  let imported;
  if (specifier.startsWith('@/')) imported = specifier.slice(2);
  if (specifier.startsWith('.')) imported = posix.normalize(posix.join(posix.dirname(path), specifier));
  if (!imported) return false;
  if (path.startsWith('gateway/src/')) {
    return belongsTo(imported, ['app', 'features', 'components', 'shared']);
  }
  if (belongsTo(path, ['shared', 'lib', 'components'])) {
    return belongsTo(imported, ['features', 'app', 'gateway']);
  }
  if (path.startsWith('features/')) return belongsTo(imported, ['app', 'gateway']);
  return path.startsWith('app/') && belongsTo(imported, ['gateway']);
}

export function inspectSource(path, source) {
  path = cleanPath(path);
  const file = sourceFile(path, source);
  const diagnostics = [];
  const dateUtility = /(?:^|\/)(?:tz|date-utils|date-anchor)\.ts$/.test(path);
  const allowUtcGetters = dateUtility || path === 'shared/lib/calendar-date.ts';

  function report(id, node, message) {
    const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
    diagnostics.push({
      id, line: line + 1, column: character + 1, message,
      fingerprint: printer.printNode(ts.EmitHint.Unspecified, node, file),
    });
  }

  function visit(node) {
    const name = method(node);
    if (ts.isElementAccessExpression(node) && method(node.expression) === 'split'
      && textOf(node.expression.arguments[0]) === 'T' && node.argumentExpression.getText(file) === '0') {
      report('TZ-001', node, 'Use a timezone-aware date formatter instead of splitting an ISO timestamp.');
    }
    if (name === 'replace' || name === 'replaceAll') {
      const [suffix, replacement] = node.arguments;
      if (suffix && /^\/Z\$\/[a-z]*$/i.test(suffix.getText(file)) && textOf(replacement) === '') {
        report('TZ-002', node, 'Keep the UTC marker when parsing or storing a timestamp.');
      }
    }
    if (!dateUtility && ts.isCallExpression(node)) {
      const dateOnlySlice = ['slice', 'substring', 'substr'].includes(name)
        && method(node.expression.expression) === 'toISOString'
        && node.arguments[0]?.getText(file) === '0' && node.arguments[1]?.getText(file) === '10';
      if (dateOnlySlice || (!allowUtcGetters && ['getUTCDate', 'getUTCMonth', 'getUTCFullYear'].includes(name))) {
        report('TZ-003', node, 'Use the app timezone helper when deriving a calendar date.');
      }
    }
    if (name === 'forEach' && node.arguments[0]?.modifiers?.some((item) => item.kind === ts.SyntaxKind.AsyncKeyword)) {
      report('ASYNC-001', node, 'forEach discards the callback promise. Use an awaited loop or Promise.all.');
    }
    const literal = textOf(node);
    if (literal !== undefined) {
      if (path.startsWith('gateway/src/') && /\bpg_(?:try_)?advisory_(?:lock(?:_shared)?|unlock(?:_shared|_all)?)\s*\(/i.test(literal)) {
        report('DB-001', node, 'Use a transaction-scoped advisory lock with the gateway pool.');
      }
      if (/^(?:[A-Za-z]:[\\/]|\/(?:Users|home|Volumes|mnt)\/)/.test(literal)) {
        report('DEV-001', node, 'Resolve local development paths from environment variables or the repository.');
      }
    }
    let specifier;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) specifier = node.moduleSpecifier;
    else if (ts.isExternalModuleReference(node)) specifier = node.expression;
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) specifier = node.argument.literal;
    else if (ts.isCallExpression(node)
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      specifier = node.arguments[0];
    }
    if (textOf(specifier) !== undefined && crossesLayers(path, textOf(specifier))) {
      report('ARCH-001', specifier, 'Move shared code to its owning layer instead of importing business code across this boundary.');
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return diagnostics;
}

const sourcePattern = /(?<!\.d)\.tsx?$/;
const sourceIgnored = /(?:^|\/)(?:node_modules(?:[.-][^/]*)?|\.next|dist|out|coverage|e2e|graphify-out)(?:\/|$)/;
const isSource = (path) => sourcePattern.test(path) && !sourceIgnored.test(path);

function listFiles(directory, ignore = () => false) {
  if (!existsSync(resolve(root, directory))) return [];
  return readdirSync(resolve(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = directory ? directory + '/' + entry.name : entry.name;
    if (ignore(path)) return [];
    return entry.isDirectory() ? listFiles(path, ignore) : [path];
  });
}

function validCommit(candidate) {
  try {
    return git('rev-parse', '--verify', '--quiet', '--end-of-options', candidate + '^{commit}').trim();
  } catch {
    return undefined;
  }
}

function compareSources(baseArg, add) {
  const head = validCommit('HEAD');
  let base;
  if (baseArg) {
    base = validCommit(baseArg);
    if (!base) throw new Error(`Git base "${baseArg}" is unavailable. Fetch it and retry, or omit --base for a local comparison.`);
  } else if (head) {
    const upstream = validCommit('origin/main');
    if (upstream) {
      try { base = git('merge-base', upstream, head).trim(); } catch {}
    }
    if (!base) {
      base = head;
      console.log('[contracts] No shared origin/main base. Comparing local changes against HEAD.');
    }
  }
  if (!base) console.log('[contracts] No Git baseline. Scanning all available TypeScript sources.');
  else console.log(`[contracts] Comparing working tree against ${base.slice(0, 12)}.`);

  const paths = [];
  const beforePaths = new Map();
  if (base) {
    const exclusions = [':(exclude)e2e/**'];
    const changes = git('diff', '--name-status', '-z', '--find-renames', base, '--', '.', ...exclusions).split('\0');
    for (let index = 0; index < changes.length - 1;) {
      const status = changes[index++];
      const previous = changes[index++];
      const renamed = status.startsWith('R');
      const path = renamed ? changes[index++] : previous;
      if (status === 'D') continue;
      paths.push(path);
      if (status !== 'A' && !sourceIgnored.test(previous)) beforePaths.set(path, previous);
    }
    paths.push(...git('ls-files', '--others', '--exclude-standard', '-z', '--', '.', ...exclusions).split('\0'));
  } else {
    paths.push(...listFiles('', (path) => sourceIgnored.test(path) || path.split('/').some((part) => part.startsWith('.'))));
  }

  for (const path of [...new Set(paths)].filter(isSource).sort()) {
    if (!existsSync(resolve(root, path))) continue;
    const counts = new Map();
    const previous = beforePaths.get(path);
    if (previous) {
      const before = git('show', `${base}:${previous}`);
      for (const { id, fingerprint } of inspectSource(previous, before)) {
        const key = id + '\0' + fingerprint;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    for (const diagnostic of inspectSource(path, read(path))) {
      const key = diagnostic.id + '\0' + diagnostic.fingerprint;
      if (counts.get(key)) counts.set(key, counts.get(key) - 1);
      else add(diagnostic.id, path, diagnostic.message, diagnostic.line, diagnostic.column);
    }
  }
}

const catalogPath = 'tools/interaction-lab/catalog.mjs';

function routeMatcher(segments) {
  const parts = segments.map((segment) => {
    if (/^\[\[\.\.\..+\]\]$/.test(segment)) return '(?:/.+)?';
    if (/^\[\.\.\..+\]$/.test(segment)) return '/.+';
    if (/^\[.+\]$/.test(segment)) return '/[^/]+';
    return '/' + segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  });
  return new RegExp('^' + parts.join('') + '/?$');
}

async function checkCatalog(add) {
  let scenes;
  try {
    ({ scenes } = await import(pathToFileURL(resolve(root, catalogPath)).href));
  } catch {
    add('LAB-001', catalogPath, 'The interaction lab scene catalog could not be imported.');
    return;
  }
  if (!Array.isArray(scenes)) {
    add('LAB-001', catalogPath, 'Export a scenes array for the interaction lab.');
    return;
  }
  const origin = 'http://interaction-lab.invalid';
  const routes = new Set();
  const ids = new Set();
  for (const scene of scenes) {
    const id = scene?.id;
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) {
      add('LAB-002', catalogPath, `Scene ID "${id}" must be nonempty and unique.`);
    }
    ids.add(id);
    const path = scene?.path;
    let url;
    if (typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && !/[\\\u0000-\u0020]/.test(path)) {
      url = URL.parse(path, origin);
    }
    if (url?.origin !== origin) {
      add('LAB-003', catalogPath, `Scene "${id}" must use a same-origin path.`);
      continue;
    }
    if (scene.sample === true) continue;
    if (url.searchParams.getAll('preview').join(',') !== '1') {
      add('LAB-004', catalogPath, `Original scene "${id}" requires preview=1 exactly once.`);
      continue;
    }
    routes.add(url.pathname.replace(/\/$/, '') || '/');
  }

  for (const path of listFiles('app').filter((path) => path.endsWith('/page.tsx'))) {
    const segments = path.split('/').slice(1, -1).filter((segment) => !/^\(.*\)$|^@/.test(segment));
    const route = '/' + segments.join('/');
    const matches = routeMatcher(segments);
    if (![...routes].some((entry) => matches.test(entry))) {
      add('LAB-001', path, `Add an original scene for ${route} to the interaction lab catalog.`);
    }
  }
}

const promptBuilder = 'gateway/src/skills/prompt-builder.ts';
const promptAssets = [
  'gateway/SHARED_AGENT.md',
  'gateway/AGENTS.md',
  'gateway/agents/briefing.md',
  'gateway/agents/onboarding.md',
];

function moduleRelativeReferences(file) {
  const references = new Set();
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'join'
      && node.arguments[0]?.getText(file) === '__dirname') {
      references.add(textOf(node.arguments[1]));
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return references;
}

function checkRuntimePrompts(add) {
  function nonempty(path) {
    if (existsSync(resolve(root, path)) && statSync(resolve(root, path)).isFile() && read(path).trim()) return true;
    add('PROMPT-001', path, 'The gateway runtime prompt must exist and be nonempty.');
    return false;
  }
  for (const path of promptAssets) nonempty(path);
  const loaders = {
    [promptBuilder]: ['../../SHARED_AGENT.md', '../../AGENTS.md', '../../agents'],
    'gateway/src/handlers/chat.ts': ['../../skills', '../../insights'],
    'gateway/src/routes/skills.ts': ['../../skills'],
    'gateway/src/mcp/server.ts': ['../../skills'],
  };
  for (const [path, expected] of Object.entries(loaders)) {
    if (!nonempty(path)) continue;
    const references = moduleRelativeReferences(sourceFile(path, read(path)));
    for (const reference of expected) {
      if (!references.has(reference)) {
        add('PROMPT-001', path, `Keep the module-relative runtime prompt reference ${reference}.`);
      }
    }
  }
  for (const directory of ['gateway/skills', 'gateway/insights']) {
    const entries = existsSync(resolve(root, directory))
      ? readdirSync(resolve(root, directory), { withFileTypes: true }).filter((entry) => entry.isDirectory())
      : [];
    if (!entries.length) add('PROMPT-001', directory, 'The gateway runtime prompt directory must contain loadable skills.');
    for (const entry of entries) {
      const path = `${directory}/${entry.name}/SKILL.md`;
      if (nonempty(path) && !/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n\s*\S/.test(read(path))) {
        add('PROMPT-001', path, 'Runtime skills require front matter and a prompt body.');
      }
    }
  }
}

const retiredSkills = new Set([
  'android-debug', 'android-feel', 'banner-design', 'brand', 'deploy', 'design',
  'design-system', 'sdd', 'slides', 'stringers', 'ui-styling', 'ui-ux-pro-max',
]);
const contextExemptions = ['gateway/AGENTS.md', 'gateway/agents/**', 'gateway/skills/**', 'gateway/insights/**', 'reports/**'];

function checkInstructionContext(add) {
  const budgetFiles = ['AGENTS.md', 'CLAUDE.md'];
  const bytes = budgetFiles.reduce((total, path) => total + (existsSync(resolve(root, path)) ? statSync(resolve(root, path)).size : 0), 0);
  if (bytes > 800) add('CTX-001', 'AGENTS.md / CLAUDE.md', `Root instruction files total ${bytes} bytes. The limit is 800 bytes.`);
  for (const directory of ['.claude/skills', '.agents/skills', '.cursor/rules']) {
    listFiles(directory, (path) => {
      const key = posix.basename(path).toLowerCase().replace(/\.(?:mdc|md)$/, '');
      if (!retiredSkills.has(key)) return false;
      const directEntry = posix.dirname(path) === directory;
      const isSkill = existsSync(resolve(root, path, 'SKILL.md'));
      if (directEntry || isSkill || directory === '.cursor/rules') {
        add('CTX-002', path, 'A retired development skill is in an automatically loaded path.');
        return true;
      }
      return false;
    });
  }
  console.log(`[contracts] Context check path exemptions: ${contextExemptions.join(', ')}.`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args[0] !== '--base' || args.length !== 2 || !args[1])) {
    throw new Error('Usage: node scripts/check-contracts.mjs [--base <git-ref>]');
  }
  let failures = 0;
  const add = (id, path, message, line, column) => {
    failures++;
    const location = line ? `${path}:${line}:${column}` : path;
    console.error(`${location} [${id}] ${message}`);
  };
  compareSources(args[1], add);
  await checkCatalog(add);
  checkRuntimePrompts(add);
  checkInstructionContext(add);
  if (failures) {
    console.error(`[contracts] ${failures} violation(s).`);
    process.exitCode = 1;
  } else console.log('[contracts] All checks passed.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`[contracts] ${error.message}`);
    process.exitCode = 1;
  });
}
