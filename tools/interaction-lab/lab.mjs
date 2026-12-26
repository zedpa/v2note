import { mountTodo } from './todo.mjs';
import { normalizeSoundOptions } from './feedback.mjs';

const modes = [...document.querySelectorAll('input[name="mode"]')];
const sound = document.querySelector('#sound');
const haptics = document.querySelector('#haptics');
const reduced = document.querySelector('#reduced');
const recording = document.querySelector('#recording');
const reset = document.querySelector('#reset');
const undo = document.querySelector('#undo');
const notice = document.querySelector('#notice');
const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
const rows = [...document.querySelectorAll('[data-sample-row]')].map((element, index) => ({
  element,
  title: ['去图书馆还书', '整理会议笔记'][index],
  checked: false,
}));
let latestChange;
let noticeTimer;
let tuning = normalizeSoundOptions(Object.fromEntries(new URLSearchParams(location.search)));

function restoreMode() {
  const requested = new URL(window.location.href).searchParams.get('mode');
  const active = modes.find((option) => option.value === requested) ?? modes[0];
  active.checked = true;
}

function syncRecording() {
  sound.disabled = recording.checked;
  haptics.disabled = recording.checked;
}

restoreMode();
syncRecording();
reduced.checked = motionPreference.matches;

function getOptions() {
  return {
    mode: modes.find((option) => option.checked).value,
    sound: sound.checked && !recording.checked && tuning.volume > 0,
    haptics: haptics.checked && !recording.checked,
    reduced: reduced.checked,
    ...tuning,
  };
}

function clearNotice() {
  window.clearTimeout(noticeTimer);
  latestChange = undefined;
  notice.textContent = '';
  undo.hidden = true;
}

function announce(message, revert) {
  clearNotice();
  latestChange = revert ? { message, revert } : undefined;
  notice.textContent = message;
  undo.hidden = !revert;
  noticeTimer = window.setTimeout(clearNotice, 3500);
}

function setRemoved(row, removed) {
  row.element.toggleAttribute('inert', removed);
  row.element.classList.toggle('is-removed', removed);
}

for (const row of rows) {
  row.demo = mountTodo(row.element, {
    title: row.title,
    caption: '今日',
    getOptions,
    onChange(checked) {
      const previous = row.checked;
      row.checked = checked;
      announce(checked ? '已完成' : '已恢复待办', () => {
        row.checked = previous;
        row.demo.restore(previous);
      });
    },
    onAction(kind) {
      row.demo.close();
      setRemoved(row, true);
      announce(kind === 'postpone' ? '已推迟到明天' : '已删除', () => {
        setRemoved(row, false);
        row.demo.restore(row.checked);
      });
    },
    onOpen() {
      rows.find((other) => other !== row).demo.close();
    },
    onPress() {
      if (latestChange) {
        notice.textContent = `${latestChange.message} · 正文可打开编辑`;
      } else {
        announce('正文可打开编辑');
      }
    },
  });
}

function syncOptions() {
  for (const row of rows) row.demo.syncOptions();
}

function resetDemo() {
  for (const row of rows) {
    row.checked = false;
    setRemoved(row, false);
    row.demo.reset();
  }
  clearNotice();
}

document.querySelector('.modes').addEventListener('change', ({ target }) => {
  const url = new URL(window.location.href);
  url.searchParams.set('mode', target.value);
  window.history.replaceState(null, '', url);
  resetDemo();
});
window.addEventListener('popstate', () => {
  restoreMode();
  tuning = normalizeSoundOptions(Object.fromEntries(new URLSearchParams(location.search)));
  resetDemo();
});
window.addEventListener('message', (event) => {
  if (event.origin !== location.origin || event.source !== window.parent || event.data?.type !== 'interaction-lab:settings') return;
  const settings = event.data.settings;
  if (!settings) return;
  const selected = modes.find(({ value }) => value === settings.mode);
  const modeChanged = selected && !selected.checked;
  if (selected) selected.checked = true;
  for (const control of [sound, haptics, reduced, recording]) {
    if (typeof settings[control.id] === 'boolean') control.checked = settings[control.id];
  }
  tuning = normalizeSoundOptions({ ...tuning, ...settings });
  syncRecording();
  if (modeChanged) resetDemo();
  syncOptions();
});
reset.addEventListener('click', resetDemo);
undo.addEventListener('click', () => {
  if (!latestChange) return;
  latestChange.revert();
  announce('已撤销');
});
document.querySelector('.settings').addEventListener('change', ({ target }) => {
  if (target === recording) syncRecording();
  syncOptions();
});
motionPreference.addEventListener('change', ({ matches }) => {
  reduced.checked = matches;
  syncOptions();
});
