import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { startLab } from './test-server.mjs';
import { scenes } from './catalog.mjs';

test('工作台独立服务', { timeout: 180000 }, async t => {
  const base = await startLab(t);
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const external = [];
  const issues = [];
  async function fresh(width = 1360) {
    const page = await browser.newPage({ hasTouch: true, viewport: { width, height: 920 } });
    page.setDefaultTimeout(5000);
    page.on('request', req => {
      if (/^https?:/.test(req.url()) && !req.url().startsWith(base)) external.push(new URL(req.url()).origin);
    });
    page.on('pageerror', err => issues.push(err.message));
    return page;
  }
  const visit = async (page, id) => {
    await page.goto(base + 'studio?scene=' + id);
    await page.waitForFunction(() => {
      const el = document.querySelector('#scene-frame');
      return el && el.contentWindow.location.href !== 'about:blank' &&
        el.contentDocument.readyState === 'complete' && !document.querySelector('#frame-status').innerText;
    }, null, { timeout: 9500 });
    return page.frameLocator('#scene-frame');
  };
  await t.test('边界与模拟录音', async () => {
    for (const path of ['package.json', 'gateway/.env', 'lab.test.mjs', 'preview-fixture.js', 'api/v1/todos']) {
      assert.ok((await fetch(base + path)).status >= 400, path);
    }
    assert.equal((await fetch(base, { method: 'POST' })).status, 405);
    const p = await fresh(390);
    await p.goto(base + 'record');
    await p.evaluate(() => {
      window.requests = 0;
      navigator.mediaDevices.getUserMedia = async () => { window.requests++; throw Error('Unexpected capture'); };
    });
    await p.locator('#fab').tap();
    await p.locator('#note').fill('仅本机');
    await p.locator('#text-form [type=submit]').tap();
    assert.match(await p.locator('#result').innerText(), /文字/);
    for (const [dx, dy, expect] of [[0, 0, /发送录音/], [-106, 0, /取消录音/], [0, -106, /指令/], [106, 0, /保存录音/]]) {
      const r = await p.locator('#fab').boundingBox();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.locator('#stage[data-phase="recording"]').waitFor();
      await p.mouse.move(x + dx, y + dy, { steps: 7 });
      await p.mouse.up();
      if (dx > 0) {
        await p.locator('#pause').tap();
        await p.locator('#resume').tap();
        await p.locator('#pause').tap();
        await p.locator('#save').tap();
      }
      assert.match(await p.locator('#result').innerText(), expect);
    }
    assert.equal(await p.evaluate(() => window.requests), 0);
    await p.close();
  });
  await t.test('反馈按场景隔离、复制不外发、音色音量与复现链接可还原', async () => {
    const p = await fresh();
    await p.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
    });
    const frame = await visit(p, 'swipe');
    await frame.locator('[role=checkbox]').first().tap();
    await p.selectOption('#sound-tone', 'clear');
    await p.locator('#sound-volume').fill('32');
    await p.locator('#play-sound').click();
    assert.equal(await frame.locator('[role=checkbox]').first().getAttribute('aria-checked'), 'true');
    await p.fill('#scene-feedback', '越线反馈再轻一点');
    await p.click('#save-feedback');
    await p.click('#copy-feedback');
    const text = await p.evaluate(() => window.copied);
    assert.match(text, /越线反馈再轻一点/);
    const link = new URL(text.match(/http:.+/)[0]);
    assert.equal(link.searchParams.get('tone'), 'clear');
    assert.equal(link.searchParams.get('volume'), '0.32');
    assert.equal(link.origin, new URL(base).origin);
    assert.equal(decodeURI(link.href).includes('越线反馈'), false);
    await p.click('[data-scene=record]');
    assert.equal(await p.inputValue('#scene-feedback'), '');
    await p.goto(link.href);
    await p.waitForFunction(() => document.getElementById('scene-feedback')?.value);
    assert.equal(await p.inputValue('#scene-feedback'), '越线反馈再轻一点');
    assert.equal(await p.inputValue('#sound-volume'), '32');
    await p.setViewportSize({ width: 360, height: 800 });
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.close();
  });
  await t.test('原版待办支持桌面拖动，正常触发完成和撤销入口', async () => {
    const page = await fresh();
    const frame = await visit(page, 'todo-date');
    const title = frame.getByTestId('swipeable-task-item').getByText('去图书馆还书', { exact: true });
    await title.waitFor();
    await title.click({ trial: true });
    const box = await title.boundingBox();
    const x = box.x + 15, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 110, y, { steps: 9 });
    await page.mouse.up();
    await frame.getByText('已完成「去图书馆还书」', { exact: true }).waitFor();
    await frame.getByText('撤销', { exact: true }).waitFor();
    assert.equal(await frame.getByText('保存', { exact: true }).isVisible(), false);
    await page.goto(base + 'audit');
    assert.match(await page.locator('body').innerText(), /18/);
    await page.close();
  });
  await t.test('所有场景可载入，真实页面只访问隔离数据', async () => {
    const mustSee = {
      'todo-date': /去图书馆还书/, 'todo-project': /收集箱/, 'todo-edit': /保存/,
      'todo-project-detail': /项目待办详情/, 'todo-create': /添加任务/, 'todo-calendar': /Mo Tu/,
      search: /搜索/, 'account-name': /修改昵称/, 'account-email': /绑定邮箱/,
      login: /登录/, register: /注册/, 'forgot-password': /验证码/, guide: /下一步/,
      settings: /快捷录入/, chat: /图书馆/, review: /复盘/,
      'daily-report': /今日简报.*上午去图书馆还书|每日回顾.*沿河散步的日记/,
      'morning-briefing': /今日简报/, 'evening-summary': /每日回顾/, 'capture-voice': /麦克风/,
    };
    const todo = [...scenes];
    const errors = [];
    async function sweep() {
      const p = await fresh();
      while (todo.length) {
        const scene = todo.shift();
        try {
          const frame = await visit(p, scene.id);
          const body = frame.locator('body');
          if (mustSee[scene.id]) await p.waitForFunction(re => new RegExp(re).test(document.querySelector('#scene-frame').contentDocument.body.innerText.replace(/\s+/g, ' ')), mustSee[scene.id].source);
          await p.waitForTimeout(480);
          const text = (await body.innerText()).replace(/\s+/g, ' ').trim();
          assert.ok(text.length || await frame.locator('canvas,textarea,input').count());
          if (mustSee[scene.id]) assert.match(text, mustSee[scene.id]);
          assert.doesNotMatch(text, /加载失败|示例中暂无这项内容|Application error/);
          if (scene.id === 'diary') {
            const permission = await body.evaluate(async () => {
              try { await navigator.mediaDevices.getUserMedia({audio:true}); return 'allowed'; }
              catch(e) { return e.name; }
            });
            assert.equal(permission, 'NotAllowedError');
          }
        } catch (err) { errors.push([scene.id, err.message.slice(0,210)]); }
      }
      await p.close();
    }
    await Promise.all([sweep(), sweep()]);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    assert.deepEqual(issues, []);
  });
});
