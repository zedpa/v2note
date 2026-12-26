import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { startLab } from './test-server.mjs';

async function moveFinger(page, target, { dx=0, dy=0, hold=0, cancel=false, during, startY=0.5 } = {}) {
  await target.waitFor();
  const box = await target.boundingBox();
  const x = Math.round(box.x + box.width/2), y = Math.round(box.y + box.height*startY);
  const session = await page.context().newCDPSession(page);
  const dispatch = (type, touchPoints) => session.send('Input.dispatchTouchEvent', {type,touchPoints});
  try {
    await dispatch('touchStart', [{x,y}]);
    if (hold) await page.waitForTimeout(hold);
    if (during) await during();
    if (dx || dy) for (let i=1;i<=8;i++) {
      await dispatch('touchMove', [{x:x+dx*i/8, y:y+dy*i/8}]);
    }
    await dispatch(cancel ? 'touchCancel' : 'touchEnd', []);
  } finally { await session.detach(); }
}

test('中缝速记与日记排版独立验收', {timeout:110000}, async t => {
  const base = await startLab(t);
  const browser = await chromium.launch({channel:'chrome'});
  t.after(() => browser.close());
  const unexpected = [];
  async function launch(path, width=390, height=844) {
    const p = await browser.newPage({viewport:{width,height}, timezoneId:'Asia/Shanghai', isMobile:width<760, hasTouch:true});
    p.setDefaultTimeout(6000);
    p.on('pageerror', err=>unexpected.push(err.message));
    p.on('request', req=>{
      if (/^https?:/.test(req.url()) && !req.url().startsWith(base)) unexpected.push('network ' + new URL(req.url()).origin);
    });
    p.on('console', msg=>{if (msg.text().includes('Blocked form submission')) unexpected.push(msg.text())});
    await p.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => {console.error('Blocked form submission: microphone access'); throw Error('no microphone');};
    });
    await p.clock.setFixedTime(new Date('2026-08-19T12:00:00+08:00'));
    await p.goto(base+path);
    return p;
  }
  const studio = (scene) => 'studio?scene='+scene+'&compare=1';
  const entry = p => p.locator('[data-compose-title]');
  const add = p => p.locator('[data-add]');
  const item = (p,label) => p.locator('[data-task]').filter({hasText:label});
  const compose = 'date-lab?variant=compose&sound=0';

  await t.test('同屏比较弹性分屏和中缝速记，修改只影响当前一侧', async () => {
    const p = await launch(studio('date-compose'),1440,900);
    const a = p.frameLocator('#scene-frame'), b = p.frameLocator('#compare-frame');
    await add(a).waitFor();
    await add(b).waitFor();
    await add(a).tap();
    await entry(a).fill('装裱相片');
    await a.locator('[data-send]').tap();
    await item(a,'装裱相片').waitFor();
    assert.equal(await item(b,'装裱相片').count(),0);
    await add(b).click();
    await b.locator('dialog[open]').waitFor();
    assert.equal(await a.locator('dialog[open]').count(),0);
    await p.close();
  });
  await t.test('在未来日期录入，中文选词回车不提交，发送一次，撤销不改变选中日期', async () => {
    const p = await launch(compose);
    const day = p.locator('[data-date="2026-08-20"]');
    await day.tap();
    await add(p).tap();
    const field = entry(p);
    await field.waitFor();
    assert.ok(await field.evaluate(el=>el.matches(':focus')));
    await field.fill('去美术馆');
    for (const init of [{isComposing:true,keyCode:13},{isComposing:false,keyCode:229}]) {
      await field.dispatchEvent('keydown', {bubbles:true, cancelable:true,key:'Enter',code:'Enter',...init});
      assert.equal(await item(p,'去美术馆').count(),0);
      assert.equal(await field.inputValue(),'去美术馆');
    }
    await field.press('Enter');
    await item(p,'去美术馆').waitFor();
    assert.equal(await item(p,'去美术馆').count(),1);
    await p.locator('[data-today]').click();
    assert.equal(await item(p,'去美术馆').count(),0);
    await day.click();
    await item(p,'去美术馆').waitFor();
    await p.locator('[data-undo]').click();
    assert.equal(await item(p,'去美术馆').count(),0);
    assert.equal(await day.getAttribute('aria-pressed'),'true');
    await p.close();
  });
  await t.test('中缝三种手势分流，拖日历与中断不产生草稿，长按仅返回待确认转写', async () => {
    const p = await launch(compose+'&reduced=1');
    const control = add(p), title = entry(p), handle = p.locator('[data-handle]').first();
    await moveFinger(p,control,{dy:177});
    assert.equal(await handle.getAttribute('aria-expanded'),'true');
    assert.equal(await title.isVisible(),false);
    await moveFinger(p,control,{dy:-182});
    assert.equal(await handle.getAttribute('aria-expanded'),'false');
    for (const params of [{cancel:true},{dx:-98}]) {
      await moveFinger(p,control,{...params,hold:440,during:()=>p.locator('[data-compose-recording]').waitFor()});
      await p.waitForTimeout(120);
      assert.equal(await title.isVisible(),false);
      assert.equal(await p.locator('[data-task]').count(),3);
    }
    await moveFinger(p,control,{hold:450});
    await title.waitFor();
    assert.ok((await title.inputValue()).trim());
    assert.equal(await p.locator('[data-task]').count(),3);
    await title.fill('手动校对过的原话');
    await p.locator('[data-send]').tap();
    await item(p,'手动校对过的原话').waitFor();
    assert.equal(await p.locator('[data-task]').count(),4);
    await p.close();
  });
  await t.test('小屏的更多设置能保存到当前任务，关闭不提交',async()=>{
    const p=await launch('studio?scene=date-compose&reduced=1',360,800);
    const f=p.frameLocator('#scene-frame');
    await add(f).click();
    await entry(f).fill('放弃本条');
    await f.locator('[data-compose-close]').click();
    assert.equal(await item(f,'放弃本条').count(),0);
    await add(f).tap();
    await entry(f).fill('下午去挑一盏灯');
    await f.locator('[data-more]').tap();
    await f.locator('[data-compose-time]').fill('15:30');
    for(const key of ['duration','priority','project','reminder']){
      const control = f.locator('[data-compose-'+key+']');
      await control.waitFor();
      await control.selectOption({index:1});
    }
    await f.locator('[data-send]').tap();
    const row = item(f,'下午去挑一盏灯');
    await row.waitFor();
    assert.match(await row.innerText(),/提醒/);
    assert.match(await f.locator('body').innerText(),/15:30/);
    assert.ok(await f.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await p.close();
  });

  await t.test('同一篇日记换排版，原话、段落、日期都保留；随手写不污染另一版', async () => {
    const p=await launch(studio('journal-folio'),1440,900);
    const a=p.frameLocator('#scene-frame'), b=p.frameLocator('#compare-frame');
    const river = '[data-entry="sample-river"]';
    let original;
    for(const f of [a,b]) {
      await f.locator(river).waitFor();
      await f.locator(river).click();
      await f.locator('[data-reader][open]').waitFor();
      const content=await f.locator('[data-reader-text]').textContent();
      assert.match(content,/早餐后绕到河边走了一段。(.|\n)*\n\n河边的路灯刚熄(.|\n)*\n\n想留住这样的早晨。/);
      original ??= content;
      assert.equal(content,original);
      await f.locator('[data-close-reader]').click();
      await f.locator('[data-prev-day]').click();
      await f.locator('[data-entry="sample-desk"]').waitFor();
      await f.locator('[data-prev-day]').click();
      await f.locator('[data-entry="sample-bread"]').waitFor();
      await f.locator('[data-today]').click();
      await f.locator(river).waitFor();
    }
    await a.locator('[data-write]').click();
    const note=a.locator('[data-write-form] textarea');
    await note.fill('河畔的长椅');
    await note.press('Enter');
    await note.pressSequentially('17:30');
    await a.locator('[data-save-note]').click();
    const copy=a.locator('[data-entry]').filter({hasText:'河畔的长椅'});
    await copy.click();
    assert.equal(await a.locator('[data-reader-text]').textContent(),'河畔的长椅\n17:30');
    assert.equal(await b.locator('[data-entry]').filter({hasText:'河畔的长椅'}).count(),0);
    await p.close();
  });
  await t.test('小屏翻日限定日期栏，正文保留滚动；两版大字无横溢', async()=>{
    for(const mode of ['folio','thread']) {
      const p=await launch('journal?variant='+mode+'&reduced=1',330,490);
      const prose=p.locator('[data-entry="sample-river"] .prose');
      const size=()=>prose.evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
      const standard=await size();
      assert.ok(standard>=16);
      await p.locator('[data-font]').tap();
      assert.ok(await size()>standard);
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await moveFinger(p,p.locator('time[data-date]'),{dx:76});
      await p.locator('[data-entry="sample-desk"]').waitFor();
      await p.locator('[data-today]').click();
      await p.locator('[data-entry="sample-river"]').waitFor();
      await p.close();
    }
  });
  await t.test('时间刻度能定位到语音，也能拖回早晨',async()=>{
    const p=await launch('journal?variant=thread&reduced=1',390,844);
    const range=p.locator('[data-timeline]');
    await p.locator('[data-time-point]').filter({hasText:'18:25'}).click();
    await p.waitForTimeout(320);
    assert.equal(await range.getAttribute('aria-valuetext'),'18:25 桥下的笛声');
    assert.equal(await p.locator('article[data-selected=true]').getAttribute('id'),'sample-bridge');
    const morning=p.locator('[data-entry="sample-river"] .prose');
    assert.doesNotMatch(await morning.innerText(),/想留住这样的早晨/);
    const evening=p.locator('[data-entry="sample-bridge"]');
    assert.match(await evening.innerText(), /语音/);
    await moveFinger(p,range,{startY:0.9,dy:-62});
    await p.locator('#sample-river[data-selected=true]').waitFor();
    assert.match(await morning.innerText(),/想留住这样的早晨/);
    await range.focus();
    await range.press('End');
    assert.equal(await range.getAttribute('aria-valuetext'),'18:25 桥下的笛声');
    await range.press('Home');
    await p.waitForTimeout(300);
    assert.equal(await range.getAttribute('aria-valuetext'),'08:40 沿河走了二十分钟');
    assert.match(await morning.innerText(),/想留住这样的早晨/);
    await p.close();
  });
  assert.deepEqual(unexpected, []);
});
