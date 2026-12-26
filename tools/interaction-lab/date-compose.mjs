import { mount as mountSplit } from './date-split.mjs';

export function mount(host, api) {
  mountSplit(host, api, mountComposer);
}

function mountComposer(root, api) {
  const seam = root.querySelector('.split-seam');
  const trigger = seam.querySelector('[data-add]');
  trigger.innerHTML = '<span aria-hidden="true">＋</span> 添加待办 <small>长按录音</small>';
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', 'compose-editor');
  const editor = document.createElement('form');
  editor.id = 'compose-editor';
  editor.className = 'compose-editor';
  editor.hidden = true;
  editor.innerHTML = `
    <div class="compose-caption"><time data-compose-date></time><span data-compose-hint>不限时间</span></div>
    <div class="compose-line">
      <button type="button" data-compose-close aria-label="关闭输入">×</button>
      <input data-compose-title name="title" aria-label="待办标题" placeholder="要做什么？" maxlength="80" enterkeyhint="send" autocomplete="off">
      <button type="button" data-more aria-expanded="false" aria-controls="compose-details" aria-label="更多选项">⋯</button>
      <button type="submit" data-send aria-label="添加待办" disabled>↑</button>
    </div>
    <div class="compose-details" id="compose-details" hidden>
      <label>时间<input data-compose-time type="time" name="time"></label>
      <label>预计时长<select data-compose-duration name="duration">
        <option value="0">未设置</option><option value="15">15 分钟</option><option value="30">30 分钟</option>
        <option value="45">45 分钟</option><option value="60">60 分钟</option><option value="90">90 分钟</option>
      </select></label>
      <label>优先级<select data-compose-priority name="priority">
        <option value="">未设置</option><option>高优先级</option><option>中优先级</option><option>低优先级</option>
      </select></label>
      <label>项目<select data-compose-project name="project">
        <option value="">未归类</option><option>工作</option><option>生活</option><option>阅读</option>
      </select></label>
      <label>提醒（仅展示）<select data-compose-reminder name="reminder">
        <option value="">不提醒</option><option>准时</option><option>提前 5 分钟</option><option>提前 15 分钟</option><option>提前 1 小时</option>
      </select></label>
    </div>`;
  const recorder = document.createElement('div');
  recorder.className = 'compose-recorder';
  recorder.dataset.composeRecording = '';
  recorder.hidden = true;
  recorder.innerHTML = `
    <span class="compose-wave" aria-hidden="true">${'<i></i>'.repeat(7)}</span>
    <div><strong role="status">模拟录音</strong><small>松手生成草稿 · 左滑取消</small></div>`;
  seam.append(editor, recorder);

  const title = editor.elements.title;
  const time = editor.elements.time;
  const dateLabel = editor.querySelector('[data-compose-date]');
  const hint = editor.querySelector('[data-compose-hint]');
  const more = editor.querySelector('[data-more]');
  const details = editor.querySelector('.compose-details');
  const send = editor.querySelector('[data-send]');
  const status = recorder.querySelector('[role=status]');
  let composing = false;
  let simulated = false;
  const refreshInput = () => { send.disabled = !title.value.trim() || composing; };
  const refreshHint = () => {
    hint.textContent = [time.value || '不限时间', simulated && '模拟转写草稿'].filter(Boolean).join(' · ');
  };
  function showDetails(show) {
    more.setAttribute('aria-expanded', String(show));
    details.hidden = !show;
  }
  function open(value = '', fromRecording = false) {
    if (!editor.hidden) return;
    editor.reset();
    showDetails(false);
    composing = false;
    simulated = fromRecording;
    title.value = value;
    refreshInput();
    refreshHint();
    recorder.hidden = true;
    seam.dataset.composeState = 'edit';
    trigger.setAttribute('aria-expanded', 'true');
    trigger.disabled = true;
    editor.hidden = false;
    title.focus({ preventScroll: true });
    if (value) title.setSelectionRange(value.length, value.length);
  }
  function close() {
    editor.hidden = true;
    recorder.hidden = true;
    delete seam.dataset.composeState;
    trigger.disabled = false;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.focus({ preventScroll: true });
  }

  function refreshDate() {
    root.toggleAttribute('data-compose-reduced', api.options().reduced);
    dateLabel.dateTime = api.selected;
    dateLabel.textContent = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', timeZone: 'UTC' })
      .format(new Date(`${api.selected}T12:00:00Z`));
  }
  api.subscribe(refreshDate);
  refreshDate();
  time.addEventListener('input', refreshHint);
  title.addEventListener('input', refreshInput);
  title.addEventListener('compositionstart', () => { composing = true; refreshInput(); });
  title.addEventListener('compositionend', () => { composing = false; refreshInput(); });
  editor.querySelector('[data-compose-close]').addEventListener('click', close);
  more.addEventListener('click', () => showDetails(details.hidden));
  send.addEventListener('click', submit);
  editor.addEventListener('keydown', (event) => {
    if (event.isComposing || composing || event.keyCode === 229) {
      if (event.key === 'Enter') event.preventDefault();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
    if (event.key === 'Enter' && event.target === title) {
      event.preventDefault();
      if (!event.repeat) submit(event);
    }
  });
  editor.addEventListener('submit', submit);
  function submit(event) {
    event.preventDefault();
    if (editor.hidden || composing || !title.value.trim()) return;
    const origin = title.getBoundingClientRect();
    const draft = Object.fromEntries(new FormData(editor));
    draft.date = api.selected;
    draft.duration = Number(draft.duration);
    close();
    const entry = api.createTask(event, draft);
    const card = root.querySelector(`[data-task="${entry.id}"] .date-task-card`);
    card.scrollIntoView({ block: 'nearest' });
    if (!api.options().reduced) {
      const end = card.getBoundingClientRect();
      const flight = document.createElement('span');
      flight.className = 'compose-flight';
      flight.setAttribute('aria-hidden', 'true');
      Object.assign(flight.style, { left: `${origin.left}px`, top: `${origin.top}px`, maxWidth: `${origin.width}px` });
      document.body.append(flight);
      const animation = flight.animate([
        { transform: 'none', opacity: 1 },
        { opacity: .88, offset: .68 },
        { transform: `translate(${end.left + 42 - origin.left}px, ${end.top + 8 - origin.top}px) scale(.85)`, opacity: 0 },
      ], { duration: 380, easing: 'cubic-bezier(.2,.8,.25,1)' });
      animation.finished.then(() => flight.remove(), () => flight.remove());
      card.animate([{ opacity: .35 }, { opacity: 1 }], { duration: 370 });
    }
  }

  function fitEditor() {
    const viewport = window.visualViewport;
    root.style.setProperty('--compose-viewport', `${viewport?.height ?? innerHeight}px`);
    if (!editor.hidden && editor.contains(document.activeElement)
      && editor.getBoundingClientRect().top + 58 > (viewport?.height ?? innerHeight) + (viewport?.offsetTop ?? 0)) {
      editor.scrollIntoView({ block: 'nearest' });
    }
  }
  window.visualViewport?.addEventListener('resize', fitEditor);
  fitEditor();

  return {
    open,
    record() {
      seam.dataset.composeState = 'record';
      recorder.hidden = false;
      this.previewCancel(false);
    },
    previewCancel(cancel) {
      recorder.toggleAttribute('data-cancel', cancel);
      const label = cancel ? '松手取消' : '模拟录音';
      if (status.textContent !== label) status.textContent = label;
    },
    endRecord(cancel) {
      if (cancel) close();
      else open('整理读书笔记', true);
    },
  };
}
