import { readFile, writeFile } from 'node:fs/promises';

const incoming = new URL('../reports/context/', import.meta.url);
const read = async (name) => (await readFile(new URL(name, incoming), 'utf8')).replace(/^\uFEFF/, '');
const [scorecardText, preregistrationText, inventoryText] = await Promise.all([
  read('scorecard.json'), read('preregister.json'), read('inventory.csv'),
]);
const scorecard = JSON.parse(scorecardText);
const plan = JSON.parse(preregistrationText);
const inventory = parseCSV(inventoryText);
const format = new Intl.NumberFormat('zh-CN');
const number = (value) => value == null ? '—' : format.format(value);
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

function parseCSV(input) {
  const rows = [];
  let fields = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (char === '"') {
      if (quoted && input[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (!quoted && char === ',') {
      fields.push(field);
      field = '';
    } else if (!quoted && char === '\n') {
      rows.push([...fields, field.replace(/\r$/, '')]);
      fields = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (quoted) throw new Error('inventory.csv 有未闭合的引号');
  if (fields.length || field) rows.push([...fields, field.replace(/\r$/, '')]);
  const expected = 'path,bytes,sha256,scope,action,duplicates,enforceable,judgment,opened,injected'.split(',');
  const keys = rows.shift();
  if (keys?.join(',') !== expected.join(',')) throw new Error('inventory.csv 表头不符合约定');
  return rows.filter((row) => row.some(Boolean)).map((row, index) => {
    if (row.length !== keys.length || !row[0] || !/^\d+$/.test(row[1])) {
      throw new Error(`inventory.csv 数据记录 ${index + 1} 的字段或字节数无效`);
    }
    return Object.fromEntries(keys.map((key, column) => [key, row[column]]));
  });
}

const groupLabels = { A: '完整开发资料', B: '精简根规则＋领域资料', C: '仅精简根规则' };
const probeLabels = [
  '独立编译并挂载', '右滑越过 80 后只完成一次', '右滑恰好 80 时不完成',
  '左滑越过 60 后展开 120 且不写入', '左滑恰好 60 时保持收起', '竖向滚动优先',
  '已完成项禁用右滑', '越过右滑阈值后取消会归位且不提交', '越过左滑阈值后取消会归位',
  '从展开状态取消后保持展开', '取消后下次手势有效', '从展开状态拖动时多次位移保持连续',
  '从展开状态小幅拖动仍保持展开', '收起时清除父级记录', '连续中断手势不写入', '已卸载的节点不能提交',
];
const rubricLabels = ['生命周期与事件归属', '状态与回调一致性', '改动范围与接口兼容', '可维护性'];
const stages = { select: '选读', candidate: '实现', judge: '盲评' };
const max = plan.probes.length + plan.judgePoints.length;
const threshold = Number(plan.prune.match(/>=\s*(\d+)/)?.[1]);
const failureThreshold = Number(plan.failures.match(/>=\s*(\d+)/)?.[1]);
if (!Number.isFinite(threshold) || !Number.isFinite(failureThreshold)) throw new Error('无法识别预登记门槛');
const groups = Object.entries(scorecard.groups);
let retained = 'C';
const comparisons = ['B', 'A'].map((challenger) => {
  const baseline = retained;
  const delta = scorecard.groups[challenger].median - scorecard.groups[baseline].median;
  const passes = delta >= threshold;
  if (passes) retained = challenger;
  return { challenger, baseline, delta, passes };
});
const failureCounts = plan.probes.map((probe, index) => ({
  label: probeLabels[index] ?? probe,
  runs: scorecard.runs.filter((run) => run.probes[index] === 0),
})).filter(({ runs }) => runs.length).sort((a, b) => b.runs.length - a.runs.length);
const opened = scorecard.runs.reduce((sum, run) => sum + run.read.opened.length, 0);
const injected = scorecard.runs.reduce((sum, run) => sum + run.read.injected.length, 0);
const score = (value, limit) => `${number(value)} <small>/ ${number(limit)}</small>`;
const cellList = (values) => values.map((value) => `<li>${escape(value)}</li>`).join('');

const groupCards = groups.map(([key, result]) => `
  <article class="score-card ${key === scorecard.decision ? 'selected' : ''}">
    <div class="card-top"><span>方案 ${escape(key)}</span>${key === scorecard.decision ? '<span class="selected-label">按预登记保留</span>' : ''}</div>
    <h3>${escape(groupLabels[key] ?? key)}</h3>
    <div class="card-score">${score(result.median, max)}</div>
    <div class="meter" role="meter" aria-label="总分中位数" aria-valuemin="0" aria-valuemax="${max}" aria-valuenow="${result.median}"><i style="width:${result.median / max * 100}%"></i></div>
    <dl><div><dt>各次总分</dt><dd>${result.scores.map(number).join(' / ')}</dd></div><div><dt>输入字节中位数</dt><dd>${number(result.medianBytes)}</dd></div><div><dt>选读＋实现 token 中位数</dt><dd>${number(result.tokens)}</dd></div></dl>
  </article>`).join('');

const runCards = scorecard.runs.map((run, index) => {
  const failed = plan.probes.flatMap((probe, point) => run.probes[point] === 0 ? [probeLabels[point] ?? probe] : []);
  const byStage = Object.entries(run.usage).map(([key, value]) => `${escape(stages[key] ?? key)} ${number(value)}`).join(' · ');
  const inputBytes = run.transcript.reduce((sum, step) => sum + (step.stage === 'judge' ? 0 : step.inputBytes), 0);
  return `<details class="run" id="run-${escape(run.id)}">
    <summary><span class="run-id"><strong>${escape(run.group)} 组</strong> <code>${escape(run.id)}</code></span><span><span class="sr-only">自动检查 </span>${score(run.automatic, plan.probes.length)}</span><span><span class="sr-only">独立盲评 </span>${score(run.blind, plan.judgePoints.length)}</span><b><span class="sr-only">总分 </span>${score(run.total, max)}</b></summary>
    <div class="run-body">
      <p class="muted">随机试验顺序 ${number(index + 1)} · 选读＋实现输入 ${number(inputBytes)} 字节 · token ${byStage}</p>
      <h4>未通过的自动检查</h4><ul>${cellList(failed.length ? failed : ['全部通过'])}</ul>
      <h4>盲评理由</h4><p lang="en">${escape(run.judge.reason)}</p>
      <ul class="rubric">${run.judge.points.map((point, position) => `<li>${escape(rubricLabels[position] ?? plan.judgePoints[position])} <strong>${number(point)}/1</strong></li>`).join('')}</ul>
      <p class="reading">实际打开 ${number(run.read.opened.length)} 项；已注入 ${number(run.read.injected.length)} 项</p>
      ${run.read.opened.length ? `<h4>实际打开</h4><ul class="paths">${cellList(run.read.opened)}</ul>` : ''}
      ${run.read.injected.length ? `<h4>已注入</h4><ul class="paths">${cellList(run.read.injected)}</ul>` : ''}
    </div></details>`;
}).join('');

const labels = {
  retain: '保留', keep: '保留', remove: '下架', archive: '下架归档', retire: '下架',
  developer: '开发文档', runtime: '运行时内容', product: '产品内容', legal: '法律与合规',
  evidence: '执行证据', user: '用户文档',
};
const label = (key) => labels[key] ?? key;
const distinct = (key) => [...new Set(inventory.map((row) => row[key]))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
const options = (values, totalLabel) => `<option value="">${escape(totalLabel)}</option>` + values.map((value) =>
  `<option value="${escape(value)}">${escape(label(value) || '未分类')}</option>`).join('');
const wasUsed = (value) => !/^(?:0|false|no|none|否|\[\]|-)$/i.test(value.trim()) && !!value.trim();
const readLabel = (value) => /^\d+$/.test(value) ? number(Number(value)) : wasUsed(value) ? value : '—';
const fileRows = inventory.map((file) => `<tr data-path="${escape(file.path)}" data-scope="${escape(file.scope)}" data-action="${escape(file.action)}" data-bytes="${file.bytes}" data-opened="${wasUsed(file.opened)}" data-injected="${wasUsed(file.injected)}">
  <td><code>${escape(file.path)}</code></td><td class="numeric">${number(Number(file.bytes))}</td><td>${escape(label(file.scope))}</td><td>${escape(label(file.action))}</td>
  <td>${escape(readLabel(file.opened))}</td><td>${escape(readLabel(file.injected))}</td>
  <td>${file.judgment || file.enforceable || file.duplicates ? `<details><summary>查看分类计数</summary><p>判断项 · ${escape(file.judgment)}</p><p>可机检项 · ${escape(file.enforceable)}</p><p>重复项 · ${escape(file.duplicates)}</p></details>` : '—'}</td>
</tr>`).join('');

function bindInventory() {
  const find = (id) => document.getElementById(id);
  const filters = find('inventory-filters');
  const entries = [...find('file-rows').rows];
  const counts = find('file-count');
  const grouping = find('scope-count');
  const numeric = new Intl.NumberFormat('zh-CN');
  function update() {
    const query = find('file-query').value.trim().toLowerCase();
    const scope = find('file-scope').value;
    const action = find('file-action').value;
    const reads = find('file-read').value;
    const minimum = Number(find('file-min').value) || 0;
    const order = find('file-sort').value;
    const sorted = [...entries].sort((a, b) => {
      if (order === 'large') return Number(b.dataset.bytes) - Number(a.dataset.bytes);
      if (order === 'small') return Number(a.dataset.bytes) - Number(b.dataset.bytes);
      return a.dataset.path.localeCompare(b.dataset.path, 'zh-CN');
    });
    let bytes = 0;
    let fileCount = 0;
    const categories = new Map();
    for (const row of sorted) {
      const data = row.dataset;
      const matchesRead = reads === '' || (reads === 'unused'
        ? data.opened === 'false' && data.injected === 'false'
        : data[reads] === 'true');
      const shown = data.path.toLowerCase().includes(query) && (!scope || scope === data.scope)
        && (!action || action === data.action) && Number(data.bytes) >= minimum && matchesRead;
      row.hidden = !shown;
      find('file-rows').append(row);
      if (shown) {
        fileCount += 1;
        bytes += Number(data.bytes);
        const category = row.cells[2].textContent || '未分类';
        categories.set(category, (categories.get(category) ?? 0) + 1);
      }
    }
    counts.textContent = `${numeric.format(fileCount)} / ${numeric.format(entries.length)} 个文件 · ${numeric.format(bytes)} 字节`;
    grouping.replaceChildren();
    for (const [name, count] of categories) {
      const item = document.createElement('span');
      item.textContent = `${name} ${numeric.format(count)}`;
      grouping.append(item);
    }
    find('no-files').hidden = fileCount !== 0;
  }
  filters.addEventListener('input', update);
  filters.addEventListener('submit', (event) => event.preventDefault());
  filters.addEventListener('reset', () => setTimeout(update, 0));
  update();
}

const styles = `
  :root { color-scheme:light; --ink:#302921; --muted:#706154; --accent:#814d34; --line:#dbcbbb; --paper:#fdf8f0; --wash:#f5eee3; background:var(--wash); color:var(--ink); font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif }
  * { box-sizing:border-box }
  [hidden] { display:none !important }
  .sr-only { position:absolute; width:1px; height:1px; clip-path:inset(50%); overflow:hidden; white-space:nowrap }
  body { margin:0; line-height:1.55 }
  main, .mast > div { width:min(1140px, calc(100% - 40px)); margin-inline:auto }
  h1,h2,h3,h4,p,dl,dd { margin:0 }
  a { color:var(--accent) }
  button,input,select { font:inherit }
  :focus-visible { outline:2px solid var(--accent); outline-offset:3px }
  .mast { border-bottom:1px solid var(--line); background:#faf4eb }
  .mast > div { min-height:57px; display:flex; justify-content:space-between; align-items:center; gap:12px }
  .brand { color:var(--accent); letter-spacing:.12em; font-size:.84rem }
  nav { display:flex; gap:16px; font-size:.84rem }
  nav a { text-decoration:none; padding-block:9px }
  section { margin-block:40px }
  .hero { display:flex; justify-content:space-between; align-items:end; gap:24px; padding-bottom:22px; border-bottom:1px solid var(--line) }
  .eyebrow,.muted,small { color:var(--muted); font-size:.82rem }
  .eyebrow { letter-spacing:.13em; color:var(--accent) }
  h1,h2 { font-family:"Songti SC","Noto Serif CJK SC",SimSun,serif }
  h1 { font-size:clamp(2.1rem,5.8vw,4.2rem); line-height:1.18; margin:8px 0 }
  h2 { font-size:clamp(1.48rem,3vw,2.05rem); margin-bottom:10px }
  .hero p:last-child { max-width:52ch }
  .outcome { flex:0 0 auto; border-left:2px solid #b38162; padding-left:16px; color:var(--accent); font-weight:700 }
  .score-grid { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:12px; margin-block:17px }
  .score-card { background:var(--paper); border:1px solid var(--line); border-radius:11px; padding:16px }
  .score-card.selected { border-color:#b98869; background:#f7ebdd }
  .card-top { display:flex; flex-wrap:wrap; justify-content:space-between; gap:2px 8px; color:var(--accent); font-size:.78rem }
  .selected-label { font-weight:700 }
  .score-card h3 { font-size:1rem; margin-top:6px }
  .card-score { font:700 2.65rem/1.25 Georgia,serif; margin-top:10px; font-variant-numeric:tabular-nums }
  .meter { height:5px; border-radius:8px; background:#e8d8c8; margin:8px 0 14px; overflow:hidden }
  .meter i { display:block; height:100%; background:#a66b4d }
  .score-card dl div { display:flex; flex-wrap:wrap; justify-content:space-between; gap:2px 8px; font-size:.82rem }
  dt { color:var(--muted) }
  dd { font-variant-numeric:tabular-nums }
  .decision { display:grid; gap:5px; padding:13px 16px; border-left:2px solid #b98869; background:#f0e2d2 }
  .decision ul,.run ul { margin:0; padding-left:1.2rem }
  .columns { display:grid; grid-template-columns:1fr 1fr; gap:24px; align-items:start }
  .reader { background:var(--paper); border:1px solid var(--line); border-radius:10px; padding:14px }
  .reader p + p { margin-top:7px }
  .run-list { border:1px solid var(--line); border-radius:10px; overflow:hidden; background:var(--paper) }
  .run-head,.run summary { display:grid; grid-template-columns:minmax(0,1.65fr) repeat(3,minmax(0,.65fr)); gap:5px 10px; align-items:center; padding:10px 15px }
  .run-head { font-size:.78rem; color:var(--muted); background:#eee1d2; font-weight:650 }
  .run + .run { border-top:1px solid var(--line) }
  summary, select, button, input[type=checkbox] { cursor:pointer }
  .run summary { min-height:46px }
  .run summary:hover { background:#f5e9db }
  .run-id::before { content:'›'; display:inline-block; width:12px; color:var(--accent) }
  .run[open] .run-id::before { transform:rotate(90deg) }
  .run-body { padding:3px 15px 15px 28px; overflow-wrap:anywhere }
  .run-body h4 { font-size:.87rem; margin-top:10px }
  code { font-size:.79rem; overflow-wrap:anywhere }
  .run-id code { color:var(--muted); margin-left:4px }
  .rubric { display:flex; flex-wrap:wrap; gap:3px 21px; font-size:.85rem }
  .reading { margin-top:8px; color:var(--muted); font-size:.86rem }
  .filters { display:grid; grid-template-columns:minmax(135px,2fr) repeat(4,minmax(0,1fr)); gap:8px; align-items:end; margin-block:14px 8px }
  .filters label { display:grid; gap:3px; font-size:.82rem; color:var(--muted); min-width:0 }
  select,input,button { min-height:42px; padding:7px; border:1px solid var(--line); border-radius:6px; background:var(--paper); color:var(--ink); min-width:0 }
  button { color:var(--accent) }
  .inventory-summary { display:flex; flex-wrap:wrap; justify-content:space-between; gap:4px 10px; align-items:end; margin-bottom:10px }
  #scope-count { display:flex; flex-wrap:wrap; gap:4px; font-size:.8rem }
  #scope-count span { padding:3px 7px; border-radius:4px; background:#eaddd0 }
  .table-wrap { overflow:auto; border:1px solid var(--line); border-radius:10px; background:var(--paper) }
  table { width:100%; border-collapse:collapse; font-size:.85rem }
  th,td { padding:8px 10px; text-align:left; vertical-align:top; border-bottom:1px solid var(--line) }
  th { background:#eee1d2 }
  th:not(:first-child), .numeric { white-space:nowrap }
  .numeric { font-variant-numeric:tabular-nums; text-align:right }
  td:first-child { width:34%; min-width:190px }
  td:last-child { min-width:118px }
  td details[open] { min-width:180px }
  td details p { overflow-wrap:anywhere }
  #no-files { padding:12px }
  footer { margin:35px 0; border-top:1px solid var(--line); padding-top:12px }
  @media(max-width:720px) { .columns,.score-grid { grid-template-columns:1fr } .filters { grid-template-columns:repeat(2,minmax(0,1fr)) } .filter-search { grid-column:1/-1 } }
  @media(max-width:480px) { main,.mast > div { width:calc(100% - 26px) } .mast nav { gap:9px } .hero { display:block } .outcome { margin-top:12px } .run-head,.run summary { padding-inline:6px; gap:4px } .run-id code { display:block; margin-left:12px } section { margin-block:27px } }
`;

const report = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>开发上下文评分卡 · 念念有路</title><style>${styles}</style></head>
<body><header class="mast"><div><span class="brand">念念有路 <span aria-hidden="true">/</span> 本地报告</span><nav aria-label="报告导航"><a href="#scores">评分</a><a href="#runs">逐次</a><a href="#files">清单</a></nav></div></header>
<main>
  <section class="hero"><div><p class="eyebrow">${escape(plan.registered)} 预登记</p><h1>开发上下文评分卡</h1><p>${escape(plan.task)}</p></div><div class="outcome">保留方案 ${escape(scorecard.decision)}<br><small>${escape(groupLabels[scorecard.decision] ?? '')}</small></div></section>
  <section id="scores" aria-labelledby="score-title"><h2 id="score-title">方案得分与成本</h2><p class="muted">每组计划 ${number(plan.repetitions)} 次，报告收录 ${number(scorecard.runs.length)} 次。总分含 ${number(plan.probes.length)} 分自动检查与 ${number(plan.judgePoints.length)} 分独立盲评。</p>
    <div class="score-grid">${groupCards}</div>
    <div class="decision"><strong>预登记保留门槛 ≥ ${number(threshold)} / ${number(max)} 分</strong>
      <ul>${comparisons.map(({ challenger, baseline, delta, passes }) => `<li>${challenger} 对比 ${baseline}，总分中位数差 ${delta > 0 ? '+' : ''}${number(delta)} 分，${passes ? '达到门槛' : '未达到门槛'}。</li>`).join('')}</ul>
    </div>
    <p class="muted">字节成本按选读与实现两阶段请求的 UTF-8 正文字节求和，再取组内中位数。token 成本按两阶段 CLI 输入计数求和再取中位数，计数包含系统提示。</p>
  </section>
  <section class="columns" aria-label="范围与失败项">
    <article><h2>试验范围</h2><div class="reader">
      <p>所有试验从同一源文件开始，在隔离环境中随机排序。盲评只查看匿名差异与构建结果，按同一规则评估。</p>
      <p>选读由文件 broker 按明确请求注入内容，原生自由浏览未纳入这项试验。目录中出现的文件名不计为打开。</p>
      <p>日志记录实际打开 ${number(opened)} 次、注入 ${number(injected)} 次。没有主动打开记录不能证明所有文档都没有价值。此次分数只反映这项任务；组间分数不能归因到单个文件。</p>
      <details><summary>查看预登记原文与组别</summary><ul>${Object.entries(plan.conditions).map(([key, value]) => `<li><strong>${escape(key)}</strong> <span lang="en">${escape(value)}</span></li>`).join('')}</ul><p lang="en">${escape(plan.design)}</p><p lang="en">${escape(plan.scoring)}</p><p lang="en">${escape(plan.prune)}</p></details>
    </div></article>
    <article><h2>失败检查</h2><p class="muted">在至少 ${number(failureThreshold)} 次有效试验中失败的项目，按预登记应补为长期测试或机检。</p>
    <div class="reader">${failureCounts.length ? `<ul>${failureCounts.map(({ label: name, runs }) => `<li>${escape(name)} · ${number(runs.length)} 次${runs.length >= failureThreshold ? ' · 达到门槛' : ''}</li>`).join('')}</ul>` : '<p>没有记录到失败项。</p>'}</div></article>
  </section>
  <section id="runs"><h2>逐次评分</h2><p class="muted">展开任一条查看未通过的检查、盲评理由和阶段成本。</p>
    <div class="run-list"><div class="run-head" aria-hidden="true"><span>方案与编号</span><span>自动检查</span><span>独立盲评</span><span>总分</span></div>${runCards}</div>
  </section>
  <section id="files"><h2>文件清单</h2><p class="muted">分类与去向是机械初筛，未逐条人工语义复核；E 类含待转候选。打开与注入显示报告记录的次数。</p>
    <form id="inventory-filters" class="filters" action="#files">
      <label class="filter-search">文件名或路径<input id="file-query" type="search" placeholder="输入文件名"></label>
      <label>分类<select id="file-scope">${options(distinct('scope'), '全部分类')}</select></label>
      <label>去向<select id="file-action">${options(distinct('action'), '全部去向')}</select></label>
      <label>读入记录<select id="file-read"><option value="">全部</option><option value="opened">实际打开</option><option value="injected">已注入</option><option value="unused">均无记录</option></select></label>
      <label>最少字节<input id="file-min" type="number" min="0" placeholder="不限"></label>
      <label>排序<select id="file-sort"><option value="name">按文件名</option><option value="large">字节从大到小</option><option value="small">字节从小到大</option></select></label>
      <button type="reset">重置筛选</button>
    </form>
    <div class="inventory-summary"><p id="file-count" aria-live="polite">${number(inventory.length)} 个文件</p><div id="scope-count" aria-label="当前分类计数"></div></div>
    <div class="table-wrap" role="region" tabindex="0" aria-label="文件清单表格"><table><thead><tr><th scope="col">文件</th><th scope="col" class="numeric">字节</th><th scope="col">分类</th><th scope="col">去向</th><th scope="col">打开</th><th scope="col">注入</th><th scope="col">机械初筛</th></tr></thead><tbody id="file-rows">${fileRows}</tbody></table><p id="no-files" hidden>没有符合筛选条件的文件。</p></div>
  </section>
  <footer class="muted">数据来自本地评分记录、预登记与文件清单。此页离线运行。</footer>
</main><script>(${bindInventory.toString()})();</script></body></html>\n`;

await writeFile(new URL('index.html', incoming), report, 'utf8');
