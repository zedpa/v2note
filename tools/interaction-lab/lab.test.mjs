import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

import { startLab } from './test-server.mjs';
test('待办交互实验室', { timeout: 45000 }, async t => {
  const url = await startLab(t);
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 800 }, hasTouch: true });
  page.setDefaultTimeout(3200);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (!request.url().startsWith(url)) errors.push('unexpected network request');
  });
  await page.addInitScript(() => {
    window.signals = { audio: 0, vibration: 0, microphones: 0 };
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args) {
      window.signals.audio++;
      return start.apply(this, args);
    };
    Object.defineProperty(navigator, 'vibrate', {
      value: () => { window.signals.vibration++; return true; },
    });
    navigator.mediaDevices.getUserMedia = async () => {
      window.signals.microphones++;
      throw Error('The lab must not use the microphone');
    };
  });
  const box = page.locator('#sample [role=checkbox]').first();
  const value = () => box.getAttribute('aria-checked');
  const signals = () => page.evaluate(() => window.signals);
  const muted = { audio: 0, vibration: 0, microphones: 0 };
  const title = page.getByText('去图书馆还书', { exact: true }).first();
  const action = name => page.getByRole('button', { name, exact: true });
  async function drag(dx, item = title, dy = 0) {
    const r = await item.boundingBox();
    const x = Math.round(r.x + 15), y = Math.round(r.y + r.height / 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 7 });
  }
  await t.test('从正文拖动，右滑松手才完成，撤销恢复', async () => {
    await page.goto(url + '?mode=crisp');
    await drag(95);
    assert.equal(await value(), 'false');
    await page.mouse.up();
    assert.equal(await value(), 'true');
    await action('撤销').tap();
    assert.equal(await value(), 'false');
  });
  await t.test('向左滑动只展开操作，点推迟从今天移出，允许撤销', async () => {
    await page.goto(url);
    await drag(-91);
    await page.mouse.up();
    assert.equal(await value(), 'false');
    assert.ok(await action('推迟').isVisible());
    await action('推迟').tap();
    await title.waitFor({ state: 'hidden' });
    await action('撤销').tap();
    await title.waitFor();
  });
  async function touchSlide(item, dx, cancel = false) {
    const rect = await item.boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const point = d => [{ x: Math.round(rect.x + 35 + d), y: Math.round(rect.y + 8) }];
    try {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(0) });
      for (let n = 1; n <= 5; n++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(dx * n / 5) });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] });
    } finally {
      await cdp.detach();
    }
  }
  await t.test('三档触摸右滑，已完成不可重复触发', async () => {
    for (const mode of ['soft', 'crisp', 'playful']) {
      await page.goto(url + '?mode=' + mode);
      await touchSlide(title, 100);
      assert.equal(await value(), 'true');
      const confirmed = await signals();
      assert.equal(confirmed.vibration, 2);
      assert.ok(confirmed.audio > 0);
      await touchSlide(title, 100);
      assert.equal(await value(), 'true');
      assert.deepEqual(await signals(), confirmed);
    }
  });
  await t.test('恰好到阈值、退回、纵向移动、触摸中断均不提交', async () => {
    for (const dx of [80, -60, 94, 100, 0]) {
      await page.goto(url + '?mode=crisp');
      const initial = await title.boundingBox();
      if (!dx) await touchSlide(title, 98, true);
      else {
        await drag(dx, title, dx === 100 ? 135 : 0);
        if (dx === 94) await page.mouse.move(initial.x + 25, initial.y + 8);
        await page.mouse.up();
      }
      await title.evaluate(el => Promise.all(el.getRootNode().getAnimations().map(a => a.finished)));
      assert.equal(await value(), 'false');
      assert.equal(await action('删除').isVisible(), false);
      assert.equal((await signals()).audio, 0);
      assert.ok(Math.abs((await title.boundingBox()).x - initial.x) < 1);
    }
  });
  await t.test('两条左滑互斥，展开后可识别原任务，删除可撤销，模拟录音静默', async () => {
    await page.goto(url + '?mode=playful');
    await page.locator('label').filter({ has: page.locator('#recording') }).click();
    const other = page.getByText('整理会议笔记', { exact: true });
    await touchSlide(title, -85);
    await title.evaluate(el => Promise.all(el.getRootNode().getAnimations().map(a => a.finished)));
    const text = await title.boundingBox(), sample = await page.locator('#sample').boundingBox();
    assert.ok(text.x >= sample.x && text.x + text.width <= (await action('推迟').boundingBox()).x);
    await touchSlide(other, -90);
    // 收起过渡中，前一条的按钮仍在画面中，必须立刻失去交互能力。
    assert.equal(await action('删除').evaluateAll(buttons =>
      buttons.filter(button => !button.closest('[inert]')).length), 1);
    await Promise.all([title, other].map(item =>
      item.evaluate(el => Promise.all(el.getRootNode().getAnimations().map(a => a.finished)))));
    assert.equal(await action('删除').count(), 1);
    await action('删除').tap();
    await other.waitFor({ state: 'hidden' });
    assert.ok(await title.isVisible());
    await action('撤销').tap();
    await other.waitFor();
    await touchSlide(title, 100);
    assert.equal(await value(), 'true');
    assert.deepEqual(await signals(), muted);
  });
  await t.test('三档可直接打开，单次触摸可完成和撤销，首次加载无声', async () => {
    for (const mode of ['soft', 'crisp', 'playful']) {
      await page.goto(url + '?mode=' + mode);
      assert.equal(await page.locator('[name=mode]:checked').inputValue(), mode);
      assert.deepEqual(await signals(), muted);
      await box.tap();
      assert.equal(await value(), 'true');
      assert.ok((await signals()).audio > 0);
      assert.equal((await signals()).vibration, 1);
      await box.tap();
      assert.equal(await value(), 'false');
    }
  });
  await t.test('拖出松手和触摸取消不改变状态或发声', async () => {
    await page.goto(url);
    const rect = await box.boundingBox();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 120, y);
    await page.mouse.up();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await cdp.detach();
    assert.equal(await value(), 'false');
    assert.deepEqual(await signals(), muted);
    await box.press('Space');
    assert.equal(await value(), 'true');
    await page.click('#reset');
    assert.equal(await value(), 'false');
  });
  await t.test('录音和减少动态在反馈中途开启时立即生效，保留勾选状态', async () => {
    await page.goto(url + '?mode=playful');
    await box.evaluate(el => {
      let stops = 0;
      const disconnect = GainNode.prototype.disconnect;
      GainNode.prototype.disconnect = function (...args) {
        stops++;
        return disconnect.apply(this, args);
      };
      el.addEventListener('pointerup', () => {
        const root = el.getRootNode();
        const before = root.getAnimations().length;
        document.querySelector('#recording').click();
        document.querySelector('#reduced').click();
        window.interrupted = { before, stops, after: root.getAnimations().length,
          particles: root.querySelector('.particles').childElementCount };
      }, { once: true });
    });
    await box.tap();
    const state = await page.evaluate(() => window.interrupted);
    assert.ok(state.before > 0 && state.stops > 0);
    assert.equal(state.after, 0);
    assert.equal(state.particles, 0);
    assert.equal(await value(), 'true');
  });
  await t.test('模拟录音、无声、减少动态和连续操作', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(url);
    assert.ok(await page.isChecked('#reduced'));
    await page.locator('label').filter({ has: page.locator('#recording') }).click();
    for (let i = 0; i < 5; i++) await box.tap();
    assert.equal(await value(), 'true');
    assert.deepEqual(await signals(), muted);
    assert.equal(await box.evaluate(el => el.getRootNode().getAnimations().length), 0);
    await page.locator('label').filter({ has: page.locator('#recording') }).click();
    await page.locator('label').filter({ has: page.locator('#sound') }).click();
    await box.tap();
    assert.deepEqual(await signals(), { ...muted, vibration: 1 });
  });
  await t.test('加载后断网连续操作，每次只触发一次，结束后无残留', async () => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(url + '?mode=crisp');
    await page.context().setOffline(true);
    try {
      for (let i = 1; i <= 10; i++) {
        await box.tap();
        assert.equal(await value(), String(i % 2 === 1));
        assert.equal((await signals()).vibration, i);
      }
      await box.evaluate(async el => {
        const root = el.getRootNode();
        await Promise.all(root.getAnimations().map(animation => animation.finished));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      assert.equal(await box.evaluate(el =>
        el.getRootNode().querySelector('.particles').childElementCount), 0);
      assert.equal((await signals()).microphones, 0);
    } finally {
      await page.context().setOffline(false);
    }
  });
  await t.test('屏幕宽度与触控区', async () => {
    for (const [width, height] of [[360, 800], [390, 844], [412, 915], [1280, 800]]) {
      await page.setViewportSize({ width, height });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const rect = await box.boundingBox();
      assert.ok(rect.width >= 48 && rect.height >= 48 && rect.y + rect.height < height);
    }
    assert.deepEqual(errors, []);
  });
});
