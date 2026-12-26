import { createFeedback, normalizeSoundOptions } from './feedback.mjs';

const clock = new Date();
const pad = (n) => String(n).padStart(2, '0');
const today = `${clock.getFullYear()}-${pad(clock.getMonth() + 1)}-${pad(clock.getDate())}`;
const shift = (date, days) => {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`;
};
const params = new URLSearchParams(location.search);
if (window.parent !== window) document.documentElement.dataset.dateEmbedded = '';
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const sound = createFeedback();
const tuning = {
  mode: ['soft', 'crisp', 'playful'].includes(params.get('mode')) ? params.get('mode') : 'crisp',
  sound: params.get('sound') !== '0', haptics: params.get('haptics') === '1', recording: false,
  reduced: params.get('reduced') === '1',
  ...normalizeSoundOptions(Object.fromEntries(params)),
};
const toneButton = document.querySelector('.date-sound');
const host = document.querySelector('#date-lab');
const dialog = document.querySelector('.date-dialog');
const form = dialog.querySelector('form');
const notice = document.querySelector('.date-notice');
const undo = notice.querySelector('[data-undo]');
const subscribers = new Set();
const entries = [
  [0, '去图书馆还书', '09:30', 45, 'mint'], [0, '整理周会的三条行动项', '11:15', 30, 'lilac'],
  [0, '下楼买面包和牛奶', '15:00', 25, 'apricot'], [1, '把阅读笔记装订成册', '10:00', 40, 'mint'],
  [2, '检查出门要带的物品', '09:00', 30, 'apricot'], [2, '把新书收进书架', '14:30', 35, 'lilac'],
  [4, '沿着河岸散步', '08:45', 45, 'mint'], [6, '给下一周留一段空白', '11:00', 20, 'lilac'],
].map(([offset, title, time, duration, color], i) => ({
  id: String(i), date: shift(today, offset), title, time, duration, color, done: false,
}));
let selected = today;
let nextId = entries.length;
let undoAction;
let undoTimer;

const options = () => ({
  ...tuning, sound: tuning.sound && !tuning.recording, haptics: tuning.haptics && !tuning.recording,
  reduced: motion.matches || tuning.reduced === true,
});
const notify = () => { for (const update of subscribers) update(); };
const feedback = (event, checked = true) => sound.play(event, checked, options());
const tasks = (date = selected) => entries.filter((entry) => entry.date === date)
  .sort((a, b) => a.time.localeCompare(b.time));

function updateSettings() {
  toneButton.setAttribute('aria-pressed', String(tuning.sound));
  if (!options().sound || tuning.volume === 0) sound.stop();
  notify();
}
toneButton.addEventListener('click', () => {
  tuning.sound = !tuning.sound;
  updateSettings();
});
motion.addEventListener('change', notify);
window.addEventListener('message', (event) => {
  if (event.origin !== location.origin || event.source !== parent || event.data?.type !== 'interaction-lab:settings') return;
  const settings = event.data.settings;
  if (!settings) return;
  if (['soft', 'crisp', 'playful'].includes(settings.mode)) tuning.mode = settings.mode;
  for (const key of ['sound', 'haptics', 'recording', 'reduced']) {
    if (typeof settings[key] === 'boolean') tuning[key] = settings[key];
  }
  Object.assign(tuning, normalizeSoundOptions({ ...tuning, ...settings }));
  updateSettings();
});

function offerUndo(message, action) {
  clearTimeout(undoTimer);
  undoAction = action;
  notice.querySelector('[role=status]').textContent = message;
  notice.hidden = false;
  undoTimer = setTimeout(() => { notice.hidden = true; undoAction = undefined; }, 4800);
}
undo.addEventListener('click', () => {
  undoAction?.();
  clearTimeout(undoTimer);
  notice.hidden = true;
  undoAction = undefined;
  notify();
});

function add() {
  form.reset();
  if (!dialog.open) dialog.showModal();
  form.elements.title.focus();
}
dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
function submitTask(event) {
  event.preventDefault();
  if (!dialog.open || !form.reportValidity()) return;
  const title = form.elements.title.value.trim();
  if (!title) {
    form.elements.title.focus();
    return;
  }
  const entry = { id: String(nextId++), date: selected, title, time: form.elements.time.value, duration: 30, color: 'mint', done: false };
  dialog.close();
  saveTask(event, entry);
}

function saveTask(event, entry) {
  entries.push(entry);
  offerUndo('已添加待办', () => entries.splice(entries.indexOf(entry), 1));
  notify();
  feedback(event);
  return entry;
}
form.addEventListener('submit', submitTask);
form.querySelector('[data-submit]').addEventListener('click', submitTask);
form.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing && event.target instanceof HTMLInputElement) submitTask(event);
});

function changeTask(event, task, action) {
  const previous = { ...task };
  const index = entries.indexOf(task);
  if (action === 'delete') entries.splice(index, 1);
  else if (action === 'postpone') task.date = shift(task.date, 1);
  else task.done = !task.done;
  offerUndo({ delete: '已删除', postpone: '已推迟到明天', toggle: task.done ? '已完成' : '已恢复待办' }[action], () => {
    if (action === 'delete') entries.splice(index, 0, task);
    Object.assign(task, previous);
  });
  notify();
  feedback(event, action === 'toggle' && task.done);
}

function mountTasks(list) {
  list.classList.add('date-tasks');
  let displayed;
  let snapshot;
  let closeOpen;
  function render() {
    const items = tasks();
    const next = items.map(({ id, done, title, time }) => [id, done, title, time].join(':')).join('|');
    if (displayed === selected && snapshot === next) return;
    const dayChanged = displayed !== selected;
    snapshot = next;
    displayed = selected;
    closeOpen = undefined;
    const scroll = list.scrollTop;
    list.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'date-empty';
      empty.textContent = '这一天还没有待办';
      list.append(empty);
    }
    for (const task of items) {
      const slot = document.createElement('div');
      slot.className = 'date-slot';
      const time = document.createElement('time');
      time.textContent = task.time || '不限时间';
      const row = document.createElement('div');
      row.className = 'date-task-shell';
      row.dataset.task = task.id;
      row.dataset.done = String(task.done);
      row.innerHTML = '<span class="date-task-done" aria-hidden="true">✓ 完成</span><div class="date-task-actions" inert><button type="button">推迟</button><button type="button">删除</button></div><div class="date-task-card"><button class="date-task-check" type="button"></button><div><strong></strong><small></small></div></div>';
      const card = row.querySelector('.date-task-card');
      const check = row.querySelector('.date-task-check');
      const actions = row.querySelector('.date-task-actions');
      card.dataset.color = task.color;
      card.toggleAttribute('data-done', task.done);
      check.setAttribute('aria-label', `${task.done ? '恢复' : '完成'}${task.title}`);
      check.setAttribute('aria-pressed', String(task.done));
      check.textContent = task.done ? '✓' : '';
      card.querySelector('strong').textContent = task.title;
      card.querySelector('small').textContent = [
        task.duration ? `${task.duration} 分钟` : '',
        task.priority, task.project, task.reminder && `提醒 ${task.reminder}`,
      ].filter(Boolean).join(' · ');
      check.addEventListener('click', (event) => changeTask(event, task, 'toggle'));
      actions.children[0].addEventListener('click', (event) => changeTask(event, task, 'postpone'));
      actions.children[1].addEventListener('click', (event) => changeTask(event, task, 'delete'));
      let drag;
      let open = false;
      const paint = (x) => {
        card.style.transform = `translateX(${x}px)`;
        row.toggleAttribute('data-right', x > 0);
        row.toggleAttribute('data-left', x < 0);
      };
      const settle = (next) => {
        if (next && closeOpen !== closeRow) closeOpen?.();
        if (next) closeOpen = closeRow;
        else if (closeOpen === closeRow) closeOpen = undefined;
        open = next;
        actions.inert = !open;
        card.style.transition = options().reduced ? 'none' : 'transform 240ms cubic-bezier(.2,.8,.25,1)';
        paint(open ? -104 : 0);
      };
      const closeRow = () => settle(false);
      card.addEventListener('pointerdown', (event) => {
        if (!event.isPrimary || event.button !== 0 || event.target.closest('button')) return;
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, axis: null };
        card.setPointerCapture(drag.id);
      });
      card.addEventListener('pointermove', (event) => {
        if (drag?.id !== event.pointerId) return;
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        if (!drag.axis && Math.max(Math.abs(dx), Math.abs(dy)) > 8) drag.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
        if (drag.axis !== 'x') return;
        if (closeOpen !== closeRow) closeOpen?.();
        card.style.transition = 'none';
        drag.dx = Math.min(task.done || open ? 0 : 112, Math.max(-118, (open ? -104 : 0) + dx));
        paint(drag.dx);
      });
      function release(event, commit) {
        if (drag?.id !== event.pointerId) return;
        const { axis, dx } = drag;
        drag = undefined;
        if (axis !== 'x') return;
        if (commit && dx > 80 && !task.done) changeTask(event, task, 'toggle');
        else settle(commit ? dx < -60 : open);
      }
      card.addEventListener('pointerup', (event) => release(event, true));
      card.addEventListener('pointercancel', (event) => release(event, false));
      card.addEventListener('lostpointercapture', (event) => {
        if (event.target === card) release(event, false);
      });
      card.tabIndex = 0;
      card.addEventListener('keydown', (event) => {
        if (event.target !== card || !['ArrowLeft', 'Escape'].includes(event.key)) return;
        event.preventDefault();
        settle(event.key === 'ArrowLeft');
        if (open) actions.firstElementChild.focus();
      });
      actions.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        settle(false);
        card.focus();
      });
      slot.append(time, row);
      list.append(slot);
    }
    list.scrollTop = dayChanged ? 0 : scroll;
  }
  subscribers.add(render);
  render();
  return () => subscribers.delete(render);
}

const api = {
  get selected() { return selected; }, today, shift, tasks, mountTasks, add, options, feedback,
  createTask(event, draft) {
    const title = draft.title.trim();
    if (!title) return;
    return saveTask(event, { ...draft, id: String(nextId++), title, color: 'mint', done: false });
  },
  select(date, event) {
    if (selected === date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    selected = date;
    notify();
    if (event) feedback(event);
  },
  subscribe(callback) {
    subscribers.add(callback);
    return () => subscribers.delete(callback);
  },
};

const requested = params.get('variant');
const variant = ['dial', 'compose'].includes(requested) ? requested : 'split';
document.documentElement.dataset.dateVariant = variant;
for (const link of document.querySelectorAll('.date-lab-header nav a')) {
  const choice = new URL(link.href).searchParams.get('variant');
  const next = new URLSearchParams(params);
  next.set('variant', choice);
  link.href = `?${next}`;
  if (choice === variant) link.setAttribute('aria-current', 'page');
}
const stylesheet = document.createElement('link');
stylesheet.rel = 'stylesheet';
stylesheet.href = `/date-${variant}.css`;
const styleReady = new Promise((resolve, reject) => {
  stylesheet.addEventListener('load', resolve, { once: true });
  stylesheet.addEventListener('error', reject, { once: true });
});
document.head.append(stylesheet);
updateSettings();
try {
  const [module] = await Promise.all([
    variant === 'compose' ? import('./date-compose.mjs') : variant === 'dial' ? import('./date-dial.mjs') : import('./date-split.mjs'), styleReady,
  ]);
  module.mount(host, api);
} catch (error) {
  host.textContent = '无法加载日期原型。';
  console.error(error);
}
