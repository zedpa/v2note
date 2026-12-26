import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { startLab } from './test-server.mjs';

const fixture = '2026-08-19'; // Wednesday in a six-row month, in local time.
const selected = '[data-date][aria-pressed="true"]';
const pause = (p, ms = 850) => p.waitForTimeout(ms);

async function center(locator) {
  await locator.waitFor();
  const {x,y,width,height} = await locator.boundingBox();
  return {x: Math.round(x + width / 2), y: Math.round(y + height / 2)};
}
async function drag(p, target, dx, dy = 0) {
  const {x,y} = await center(target);
  await p.mouse.move(x, y);
  await p.mouse.down();
  await p.mouse.move(x + dx, y + dy, { steps: 8 });
  await p.mouse.up();
}
async function touch(p, target, dx, dy, cancel = false) {
  const client = await p.context().newCDPSession(p);
  const {x, y} = await center(target);
  const send = (type, touchPoints) => client.send('Input.dispatchTouchEvent', {type, touchPoints});
  try {
    await send('touchStart', [{x,y}]);
    for (let i = 1; i <= 7; i++) await send('touchMove', [{x:x+dx*i/7, y:y+dy*i/7}]);
    await send(cancel ? 'touchCancel' : 'touchEnd', []);
  } finally { await client.detach(); }
}

test('以找一天安排一件事为目标，比较两种交互', {timeout: 100000}, async t => {
  const base = await startLab(t);
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const errors = [];
  async function open(url, width = 360, height = 740) {
    const p = await browser.newPage({viewport: {width, height}, hasTouch:true, timezoneId:'Asia/Shanghai'});
    p.setDefaultTimeout(4500);
    p.on('pageerror', e => errors.push(e.message));
    p.on('request', r => {
      if (/^https?:/.test(r.url()) && !r.url().startsWith(base)) errors.push('unexpected request to ' + new URL(r.url()).origin);
    });
    await p.clock.setFixedTime(new Date(fixture + 'T12:00:00+08:00'));
    await p.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value:{writeText: async text => {window.copied = text;}} });
      window.plays = 0;
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function(...args) { window.plays++; return start.apply(this,args); };
    });
    await p.goto(base + url);
    return p;
  }
  const current = async page => page.locator(selected).getAttribute('data-date');
  const task = page => page.locator('[data-task]').filter({hasText:'去图书馆还书'}).first();

  await t.test('默认进入探索，原型独立，参考文件留在本页，分享不泄露本地笔记', async () => {
    const p = await open('studio', 1520, 980);
    const first = p.frameLocator('#scene-frame');
    await first.locator('[data-calendar]').waitFor();
    assert.equal(await current(first), fixture);
    await p.locator('#compare-concepts').click();
    const second = p.frameLocator('#compare-frame');
    await second.locator('[data-dial]').waitFor();
    assert.equal(await current(second), fixture);
    await second.locator('[data-free]').click();
    await pause(p);
    assert.notEqual(await current(second), fixture);
    assert.equal(await current(first), fixture);
    await p.fill('#concept-effect', '只用拇指找空日');
    await p.fill('#concept-reference', 'https://example.invalid/private-look');
    await p.click('#save-concept-notes');
    await p.locator('.local-reference summary').click();
    await p.setInputFiles('#concept-local-file', {
      name: 'private-look.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
    });
    const photo = p.locator('#concept-local-preview img');
    await photo.waitFor({state:'attached'});
    assert.match(await photo.getAttribute('src'), /^blob:/);
    await p.click('#clear-concept-local');
    assert.equal(await photo.count(), 0);
    await p.click('#compare-concepts');
    await p.locator('[data-concept-scene="date-dial"]').click();
    await first.locator('[data-dial]').waitFor();
    assert.equal(await p.inputValue('#concept-effect'), '只用拇指找空日');
    await p.fill('#scene-feedback','停下时轻响一声');
    await p.click('#copy-feedback');
    const text = await p.evaluate(() => window.copied);
    for (const word of ['唱盘','停下时轻响一声','只用拇指找空日','https://example.invalid/private-look']) assert.ok(text.includes(word), word);
    await p.click('#copy-link');
    const link = await p.evaluate(() => window.copied);
    assert.equal(new URL(link).searchParams.get('scene'), 'date-dial');
    assert.doesNotMatch(decodeURI(link), /private-look|拇指|轻响/);
    await p.goto(link);
    await first.locator('[data-dial]').waitFor();
    assert.equal(await p.inputValue('#concept-effect'), '只用拇指找空日');
    await p.locator('[data-concept-scene="todo-date"]').click();
    await first.getByText('去图书馆还书', {exact:true}).first().waitFor({timeout:10000});
    await p.close();
  });

  await t.test('手指下拉实时让出空间，中途取消归位，松手后整月保留当前周', async () => {
    const p = await open('date-lab?variant=split');
    const handle = p.locator('[data-handle]').first();
    await task(p).waitFor();
    const a = await center(handle);
    const before = await center(task(p));
    await p.mouse.move(a.x,a.y);
    await p.mouse.down();
    await p.mouse.move(a.x,a.y+80, {steps:7});
    await pause(p,160);
    const half = await center(handle);
    assert.ok(half.y > a.y+25 && half.y < a.y+130, JSON.stringify({a,half}));
    assert.ok((await center(task(p))).y > before.y+20);
    await p.mouse.move(a.x,a.y+200,{steps:6});
    await p.mouse.up();
    await pause(p,1100);
    const b = await center(handle);
    assert.equal(await handle.getAttribute('aria-expanded'), 'true');
    assert.ok(b.y > half.y+48, JSON.stringify({half,b}));
    assert.equal(await current(p),fixture);
    await p.locator('[data-date="2026-08-31"]').waitFor();
    await touch(p,handle,1,-150,true);
    await pause(p);
    assert.equal(await handle.getAttribute('aria-expanded'),'true');
    assert.ok(Math.abs((await center(handle)).y - b.y) < 3);
    await touch(p,handle,1,-185);
    await pause(p,1100);
    assert.equal(await handle.getAttribute('aria-expanded'),'false');
    assert.equal(await current(p),fixture);
    await handle.tap();
    await pause(p);
    await p.locator('[data-date="2026-08-31"]').tap();
    await pause(p);
    assert.equal(await current(p),'2026-08-31');
    await p.locator('[data-today]').first().click();
    await pause(p);
    assert.equal(await current(p), fixture);
    await p.close();
  });

  await t.test('同一中缝，点按新增、拖动展开，切月和切周都不误触任务', async () => {
    const p = await open('date-lab?variant=split&reduced=1',390,844);
    const add = p.locator('[data-add]');
    const handle = p.locator('[data-handle]').first();
    await touch(p,add,3,178);
    assert.equal(await handle.getAttribute('aria-expanded'),'true');
    assert.equal(await p.locator('dialog').isVisible(),false);
    await touch(p,p.locator(selected),-96,2);
    assert.equal(await current(p),'2026-09-19');
    await handle.tap();
    await p.locator('[data-handle][aria-expanded=false]').first().waitFor();
    await touch(p,p.locator(selected),-102,-3);
    assert.equal(await current(p),'2026-09-26');
    await p.locator('[data-today]').tap();
    assert.equal(await current(p),fixture);
    assert.equal(await p.locator('[data-task]').count(),3);
    await add.tap();
    const field = p.locator('[data-task-title]');
    await field.fill('周末骑行');
    await field.press('Enter');
    assert.equal(await p.locator('[data-task]').filter({hasText:'周末骑行'}).count(),1);
    await p.close();
  });

  await t.test('拨动日期有惯性，取消回到起点，找空日后可以在当天添加', async () => {
    const p = await open('date-lab?variant=dial');
    const dial = p.locator('[data-dial]');
    await task(p).waitFor();
    assert.equal(await current(p),fixture);
    await touch(p,dial,-109,1,true);
    await pause(p);
    assert.equal(await current(p),fixture);
    await touch(p,dial,-92,1);
    await pause(p);
    assert.ok((await current(p)) > fixture);
    await p.locator('[data-today]').click();
    await pause(p,250);
    await p.locator('[data-free]').click();
    await pause(p);
    assert.equal(await current(p),'2026-08-22');
    assert.equal(await p.locator('[data-task]').count(),0);
    await p.locator('[data-add]').first().tap();
    await p.fill('dialog input[name=title]', '和小宇看展');
    await p.locator('dialog [type=submit]').click();
    await p.locator('[data-task]').getByText('和小宇看展',{exact:true}).waitFor();
    await p.locator('[data-today]').click();
    assert.equal(await current(p),fixture);
    assert.equal(await p.getByText('和小宇看展').count(), 0);
    await p.locator('[data-free]').click();
    assert.equal(await current(p),'2026-08-24');
    await p.close();
  });

  for (const variant of ['split', 'dial']) {
    await t.test(variant + ' 同一条任务可左右滑、推迟和撤销，手势不切日期', async () => {
      const p = await open('date-lab?variant='+variant, 390, 844);
      const row = task(p);
      const title = row.getByText('去图书馆还书', {exact:true});
      await title.waitFor();
      await touch(p,title,108,0,true);
      await pause(p,320);
      assert.equal(await p.locator('[data-undo]').isVisible(),false);
      assert.equal(await row.getAttribute('data-done'),'false');
      await touch(p,title,110,0);
      await p.locator('[data-undo]').waitFor();
      assert.equal(await row.getAttribute('data-done'),'true');
      assert.match(await p.locator('[role=status]').last().innerText(),/完成/);
      assert.equal(await current(p),fixture);
      await p.locator('[data-undo]').click();
      assert.equal(await row.getAttribute('data-done'),'false');
      await drag(p,title,-90,1);
      await pause(p,300);
      assert.equal(await current(p),fixture);
      await row.getByRole('button',{name:'推迟'}).tap();
      assert.equal(await row.count(),0);
      await p.locator('[data-undo]').tap();
      await title.waitFor();
      assert.equal(await current(p),fixture);
      assert.ok(await p.evaluate(() => window.plays>0));
      await p.close();
    });
    await t.test(variant + ' 360 窄屏、静音、减少动态、全屏设置与本地添加', async () => {
      const p = await open('studio?scene=date-'+variant+'&reduced=1&sound=0&haptics=0',360,800);
      const f = p.frameLocator('#scene-frame');
      await task(f).waitFor();
      const control = variant === 'split' ? '[data-handle]' : '[data-free]';
      const full = new URL(await p.locator('#concept-fullscreen').getAttribute('href'),base);
      for (const [k,v] of [['sound','0'],['haptics','0'],['reduced','1']]) assert.equal(full.searchParams.get(k),v,k);
      for (const container of [p,f]) assert.ok(await container.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await f.locator(control).first().tap();
      if (variant === 'split') {
        assert.equal(await f.locator(control).first().getAttribute('aria-expanded'),'true');
        await f.locator(control).first().tap();
      }
      await f.locator('[data-add]').first().tap();
      await f.locator('dialog input[name=title]').fill('听半小时音乐');
      await f.locator('dialog [type=submit]').tap();
      await f.getByText('听半小时音乐', {exact:true}).first().waitFor();
      assert.equal(await f.locator('body').evaluate(() => window.plays),0);
      await p.close();
    });
  }
  assert.deepEqual(errors, []);
});
