import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectSource } from '../../scripts/check-contracts.mjs';
import { evaluate } from '../../scripts/check-release-metrics.mjs';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scenes } from '../interaction-lab/catalog.mjs';

test('实验室构建固定使用本地同步通道，忽略工作区的其他网关配置', () => {
  const script = fileURLToPath(new URL('../../scripts/build-lab.mjs', import.meta.url));
  const config = JSON.parse(execFileSync(process.execPath, [script, '--print-config'], {
    encoding: 'utf8', env: { ...process.env, NEXT_PUBLIC_GATEWAY_URL: 'wss://unwanted.invalid',
      NEXT_PUBLIC_GATEWAY_HTTP_URL: 'https://unwanted.invalid', SENTRY_DSN: 'test', NEXT_PUBLIC_SENTRY_DSN: 'test' },
  }));
  assert.deepEqual(config, { NEXT_PUBLIC_GATEWAY_URL: 'ws://127.0.0.1:3347',
    NEXT_PUBLIC_GATEWAY_HTTP_URL: 'http://127.0.0.1:3347', SENTRY_DSN: '', NEXT_PUBLIC_SENTRY_DSN: '' });
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.scripts['lab:build'], 'node scripts/build-lab.mjs');
  assert.doesNotMatch(manifest.scripts.build, /build-lab/);
});

test('首页每一个可切换面板都有可直达的原版场景', () => {
  const source = readFileSync(new URL('../../app/page.tsx', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('page.tsx', source, ts.ScriptTarget.Latest, true);
  const panels = new Set();
  function visit(node) {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) {
      for (const [a, b] of [[node.left, node.right], [node.right, node.left]]) {
        if (ts.isIdentifier(a) && a.text === 'activeOverlay' && ts.isStringLiteralLike(b)) panels.add(b.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  assert.ok(panels.size > 0, '首页切换方式已改变，需要更新场景盘点');
  const jumps = new Set(scenes.filter(s => !s.sample).map(s => s.jump));
  assert.deepEqual([...panels].filter(id => !jumps.has(id)), []);
});

test('按登记的九次实验原始分数重算中位数和保留决定', () => {
  const read = path => readFileSync(new URL('../../reports/context/' + path, import.meta.url), 'utf8');
  const registration = read('preregister.json');
  const plan = JSON.parse(registration);
  const card = JSON.parse(read('scorecard.json'));
  assert.equal(createHash('sha256').update(registration).digest('hex'), card.registeredSHA256);
  assert.equal(new Set(card.fixtures.map(f => f.code)).size, 1);
  assert.equal(new Set(card.fixtures.map(f => f.commit)).size, 9);
  assert.equal(new Set(card.runs.map(f => f.id)).size, 9);
  const medians = {};
  for (const group of ['A','B','C']) {
    const rows = card.runs.filter(run => run.group === group);
    assert.equal(rows.length, plan.repetitions);
    const scores = rows.map(row => {
      const dir = 'blind/' + row.id + '/';
      const data = JSON.parse(read(dir + 'result.json'));
      assert.equal(card.fixtures.find(f => f.name === row.id).condition, group);
      assert.equal(data.probes.length, plan.probes.length);
      assert.equal(data.judge.points.length, plan.judgePoints.length);
      const points = data.probes.concat(data.judge.points);
      assert.ok(points.every(x => x === 1 || x === 0));
      assert.equal(row.total, points.reduce((a,b) => a+b, 0));
      assert.deepEqual(row.transcript.map(x => x.stage), ['select', 'candidate', 'judge']);
      for (const file of ['candidate.diff','build.js.txt']) {
        const text = read(dir + file);
        assert.ok(text.length > 200);
        assert.doesNotMatch(text, /\b[\da-f]{40}\b|CLAUDE\.md|AGENTS\.md|refs\/heads|ablation-2212/i);
      }
      return row.total;
    });
    medians[group] = scores.sort((a,b) => a-b)[1];
    assert.equal(medians[group], card.groups[group].median);
  }
  let keep = 'C';
  for (const candidate of ['B','A']) if (medians[candidate] >= medians[keep]+2) keep = candidate;
  assert.equal(card.decision, keep);
});

const ids = (src, path = 'features/todos/item.tsx') => inspectSource(path, src).map(x => x.id);
test('同步游标保留微秒、时区和次序，先拦截无效日期再访问数据', async () => {
  const source = readFileSync(new URL('../../gateway/src/routes/sync.ts', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const calls = [], exports = {};
  const fake = {
    getUserId: () => 'demo',
    query: async (_sql, args) => { calls.push(args); return []; },
    sendJson: (res, data) => { res.data = data; },
    sendError: (res, _error, status) => { res.status = status; },
  };
  new Function('require', 'exports', code)(() => fake, exports);
  let pull;
  exports.registerSyncRoutes({ post() {}, get(path, fn) {
    assert.equal(path, '/api/v1/sync/pull');
    pull = fn;
  } });
  const id = '7929bc6c-d123-4735-aca4-837b984bc5cc';
  for (const cursor of ['2024-02-29T05:59:20.000123+08:00|' + id, '2024-12-31T23:59:59Z']) {
    const res = {};
    await pull({}, res, {}, { cursor });
    assert.equal(res.data.cursor, cursor);
    const [stamp, recordId] = cursor.split('|');
    assert.deepEqual(calls.at(-1), ['demo', stamp, recordId ?? null, 50]);
  }
  for (const cursor of ['2025-02-29T00:00:00Z', '2025-02-30T00:00:00Z', '2024-13-12T00:00:00Z',
    '2024-01-02T00:00:00', '2024-01-02T00:00:00Z|bad', '2024-01-02T00:00:00Z|' + id + '|x']) {
    const res = {};
    await pull({}, res, {}, { cursor });
    assert.equal(res.status, 400);
  }
  assert.equal(calls.length, 2);
});
test('calendar mistakes across method, element access and different whitespace', () => {
  assert.deepEqual(ids("const stamp = new Date().toISOString();"), []);
  assert.deepEqual(ids("const day = new Date().toISOString().slice(0, 10)"), ['TZ-003']);
  assert.deepEqual(ids("query('select pg_advisory_lock($1)')", 'gateway\\src\\tools\\search.ts'), ['DB-001']);
  assert.deepEqual(ids("const d = ts.split ( 'T' ) [0]"), ['TZ-001']);
  assert.deepEqual(ids("const d = ts.replace(/Z$/i, '')"), ['TZ-002']);
  assert.ok(ids('const d = date.toISOString().substring(0,10)').includes('TZ-003'));
  assert.deepEqual(ids("const d = parseScheduledTime(ts); const today = getLocalToday();"), []);
  assert.deepEqual(ids("// date.toISOString().slice(0, 10)\nconst d = date.toISOString()"), []);
});
test('session locks are rejected, transaction scoped locks are allowed', () => {
  const gateway = 'gateway/src/db/repositories/sample.ts';
  assert.deepEqual(ids("query('SELECT pg_advisory_lock($1)')", gateway), ['DB-001']);
  assert.deepEqual(ids("query('SELECT pg_try_advisory_lock_shared($1)')", gateway), ['DB-001']);
  assert.deepEqual(ids("query('SELECT pg_advisory_xact_lock($1)')", gateway), []);
});
test('shared and gateway cannot import UI business code', () => {
  assert.deepEqual(ids("import x from '@/features/tasks/list'", 'shared/view.ts'), ['ARCH-001']);
  assert.deepEqual(ids("await import('../../features/tasks/list')", 'gateway/src/app.ts'), ['ARCH-001']);
  assert.deepEqual(ids("const x = require('../gateway/src/api')", 'app/page.tsx'), ['ARCH-001']);
  assert.deepEqual(ids("import type { Item } from '@/shared/contracts/item'"), []);
});
test('async forEach loses completion, awaited sequences stay valid', () => {
  assert.deepEqual(ids('list.forEach(async (row) => await save(row))'), ['ASYNC-001']);
  assert.deepEqual(ids('await Promise.all(list.map(async row => save(row)))'), []);
});
test('reject machine-local paths, report the exact location', () => {
  const issues = inspectSource('app/view.tsx', '\nconst root = "/Users/demo/src"');
  assert.equal(issues[0].id, 'DEV-001');
  assert.equal(issues[0].line, 2);
  assert.deepEqual(ids("const root = new URL('./app/', import.meta.url)"), []);
});

test('验收数据在边界值通过，不接受遗漏、伪造类型和越界统计', () => {
  const valid = {
    firstResultMs: 30000,
    voice: { n: 100, p95Ms: 3000, errors: 0, timeouts: 0 },
    text: { n: 100, p95Ms: 3000, errors: 0, timeouts: 0 },
    recovery: { repeatsPerCase: 20, lost: 0, duplicates: 0, crossAccount: 0, traceRate: 1 },
    model: { samples: 120, holdout: 30, actionF1: .95, timeAccuracy: .95,
      falseCreationRate: .02, costPer100: 1, baselineCostPer100: 1 },
  };
  assert.deepEqual(evaluate(valid), []);
  for (const key of Object.keys(valid)) {
    const sample = structuredClone(valid);
    delete sample[key];
    assert.ok(evaluate(sample).some(field => field.split('.')[0] === key));
  }
  for (const [group, key, value] of [
    ['voice','n',99], ['text','p95Ms',3001], ['text','errors',-1],
    ['voice','timeouts',101], ['voice','n',100.5], ['text','n','100'],
    ['recovery','duplicates',1], ['recovery','lost',1], ['recovery','crossAccount',1],
    ['recovery','traceRate',.9999], ['recovery','repeatsPerCase',19],
    ['model','samples',119], ['model','holdout',121], ['model','actionF1',.949],
    ['model','timeAccuracy',NaN], ['model','falseCreationRate',.021],
    ['model','costPer100',1.001], ['model','baselineCostPer100',Infinity],
  ]) {
    const sample = structuredClone(valid);
    sample[group][key] = value;
    assert.ok(evaluate(sample).includes(group + '.' + key));
  }
});
