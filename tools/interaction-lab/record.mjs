import { createFeedback, getPreset, normalizeSoundOptions, presets } from './feedback.mjs';

const HOLD_MS = 300;
const SWIPE_PX = 80;
const $ = (id) => document.getElementById(id);
const stage = $('stage');
const fab = $('fab');
const capture = $('capture');
const result = $('result');
const pause = $('pause');
const resume = $('resume');
const sheet = $('text-sheet');
const note = $('note');
const modeInputs = [...document.querySelectorAll('[name="mode"]')];
const sound = $('sound');
const haptics = $('haptics');
const reduced = $('reduced');
const systemMotion = matchMedia('(prefers-reduced-motion: reduce)');
const feedback = createFeedback();
const query = new URLSearchParams(location.search);
const requestedMode = query.get('mode');
if (query.get('embed') === '1') document.documentElement.dataset.embedded = 'true';
const options = {
  mode: Object.hasOwn(presets, requestedMode) ? requestedMode : 'crisp',
  sound: true,
  haptics: true,
  reduced: systemMotion.matches,
  recording: false,
  ...normalizeSoundOptions(Object.fromEntries(query)),
};
let phase = 'idle';
let pointer;
let holdTimer;
let clock;
let startedAt;
let elapsed = 0;

function applyOptions() {
  const preset = getPreset(options.mode);
  modeInputs.find((input) => input.value === options.mode).checked = true;
  sound.checked = options.sound;
  haptics.checked = options.haptics;
  reduced.checked = options.reduced;
  stage.dataset.reduced = options.reduced;
  stage.style.setProperty('--duration', `${preset.time}ms`);
  stage.style.setProperty('--overshoot', preset.overshoot);
  stage.style.setProperty('--press', 1 + (1 - preset.press) * .52);
  if (!options.sound || options.recording || options.volume === 0) feedback.stop();
}

function play(event, accepted) {
  if (!options.recording) feedback.play(event, accepted, options);
}

for (const input of modeInputs) {
  input.addEventListener('change', () => {
    if (input.checked) options.mode = input.value;
    applyOptions();
  });
}
for (const control of [sound, haptics, reduced]) {
  control.addEventListener('change', () => {
    options[control.id] = control.checked;
    applyOptions();
  });
}
window.addEventListener('message', (event) => {
  if (event.origin !== location.origin || event.source !== window.parent || event.data?.type !== 'interaction-lab:settings') return;
  const settings = event.data.settings;
  if (!settings) return;
  if (Object.hasOwn(presets, settings.mode)) options.mode = settings.mode;
  for (const key of ['sound', 'haptics', 'reduced', 'recording']) {
    if (typeof settings[key] === 'boolean') options[key] = settings[key];
  }
  Object.assign(options, normalizeSoundOptions({ ...options, ...settings }));
  applyOptions();
});
applyOptions();

const wave = $('wave');
for (let index = 0; index < 29; index++) {
  const bar = document.createElement('i');
  const envelope = 1 - Math.abs(index - 14) / 20;
  const variation = .35 + ((index * 13) % 19) / 28;
  bar.style.setProperty('--height', `${Math.round(74 * envelope * variation)}px`);
  bar.style.setProperty('--speed', `${240 + (index * 97) % 300}ms`);
  bar.style.setProperty('--offset', `-${(index * 79) % 420}ms`);
  wave.append(bar);
}

function resetSwipe() {
  stage.dataset.direction = 'none';
  stage.style.setProperty('--progress', 0);
  stage.style.setProperty('--travel-x', '0px');
  stage.style.setProperty('--travel-y', '0px');
}

function renderPhase(next) {
  phase = next;
  stage.dataset.phase = next;
  const holding = next === 'recording';
  const locked = next === 'locked';
  const paused = next === 'paused';
  fab.hidden = locked || paused;
  capture.hidden = !(holding || locked || paused);
  $('swipe-guide').hidden = !holding;
  $('release').hidden = !holding;
  $('release').textContent = '松开发送';
  pause.hidden = !locked;
  $('locked-panel').hidden = !paused;
  $('capture-status').querySelector('span').textContent = paused ? '模拟录音已暂停' : locked ? '锁定录音中' : '模拟录音中';
  resetSwipe();
}

function updateTime() {
  const total = Math.floor((elapsed + (startedAt === undefined ? 0 : performance.now() - startedAt)) / 1000);
  $('duration').value = [Math.floor(total / 60), total % 60].map((part) => String(part).padStart(2, '0')).join(':');
}

function startClock() {
  startedAt = performance.now();
  updateTime();
  clock = window.setInterval(updateTime, 160);
}

function stopClock() {
  window.clearInterval(clock);
  if (startedAt !== undefined) elapsed += performance.now() - startedAt;
  startedAt = undefined;
  updateTime();
}

function startRecording(next) {
  feedback.stop();
  result.textContent = '';
  elapsed = 0;
  renderPhase(next);
  startClock();
}

function finish(event, message, accepted) {
  stopClock();
  renderPhase('idle');
  result.textContent = message;
  play(event, accepted);
}

function openText() {
  result.textContent = '';
  if (!sheet.open) sheet.showModal();
}

function gesture(event) {
  const dx = event.clientX - pointer.x;
  const dy = pointer.y - event.clientY;
  const up = Math.max(0, dy);
  const side = Math.abs(dx);
  return { dx, dy, side, up, verticalLead: up > side * 1.15, horizontalLead: side > up * .85 };
}

fab.addEventListener('pointerdown', (event) => {
  if (!event.isPrimary || event.button !== 0 || phase !== 'idle') return;
  pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
  fab.setPointerCapture(event.pointerId);
  renderPhase('pressing');
  result.textContent = '';
  holdTimer = window.setTimeout(() => {
    if (pointer) startRecording('recording');
  }, HOLD_MS);
});
fab.addEventListener('pointermove', (event) => {
  if (pointer?.id !== event.pointerId || phase !== 'recording') return;
  const { dx, dy, side, up, verticalLead, horizontalLead } = gesture(event);
  const preview = SWIPE_PX * .45;
  let direction = 'none';
  let distance = 0;
  if (up > preview && verticalLead) {
    direction = 'up';
    distance = up;
  } else if (side > preview && horizontalLead) {
    direction = dx < 0 ? 'left' : 'right';
    distance = side;
  }
  stage.dataset.direction = direction;
  stage.style.setProperty('--progress', Math.min(1, distance / SWIPE_PX));
  stage.style.setProperty('--travel-x', `${dx * .35}px`);
  stage.style.setProperty('--travel-y', `${Math.min(0, -dy * .35)}px`);
  $('release').textContent = {
    left: '松开取消', up: '松开发送指令', right: '松开锁定', none: '松开发送',
  }[distance > SWIPE_PX ? direction : 'none'];
});

fab.addEventListener('pointerup', (event) => {
  if (pointer?.id !== event.pointerId) return;
  const { dx, up, verticalLead } = gesture(event);
  pointer = undefined;
  window.clearTimeout(holdTimer);
  if (phase === 'pressing') {
    renderPhase('idle');
    openText();
  } else if (phase === 'recording') {
    if (up > SWIPE_PX && verticalLead) finish(event, '已模拟发送指令', true);
    else if (dx < -SWIPE_PX) finish(event, '已取消录音', false);
    else if (dx > SWIPE_PX) {
      renderPhase('locked');
      pause.focus({ preventScroll: true });
    } else finish(event, '已模拟发送录音', true);
  }
});

function abortPointer(event) {
  if (pointer?.id !== event.pointerId) return;
  pointer = undefined;
  window.clearTimeout(holdTimer);
  if (phase === 'recording') finish(event, '已取消录音', false);
  else renderPhase('idle');
}
fab.addEventListener('pointercancel', abortPointer);
fab.addEventListener('lostpointercapture', abortPointer);
fab.addEventListener('contextmenu', (event) => event.preventDefault());
fab.addEventListener('click', (event) => {
  if (event.detail === 0 && phase === 'idle') openText();
});

pause.addEventListener('click', () => {
  stopClock();
  renderPhase('paused');
  resume.focus({ preventScroll: true });
});
resume.addEventListener('click', () => {
  renderPhase('locked');
  startClock();
  pause.focus({ preventScroll: true });
});
for (const [id, message, accepted] of [
  ['cancel', '已取消录音', false],
  ['save', '已模拟保存录音', true],
]) {
  $(id).addEventListener('click', (event) => {
    finish(event, message, accepted);
    fab.focus({ preventScroll: true });
  });
}

$('close-text').addEventListener('click', () => sheet.close());
$('start-locked').addEventListener('click', () => {
  sheet.close();
  startRecording('locked');
  pause.focus({ preventScroll: true });
});
$('text-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!note.value.trim()) {
    note.focus();
    return;
  }
  sheet.close();
  note.value = '';
  result.textContent = '已模拟保存文字';
  play(event, true);
});
sheet.addEventListener('click', (event) => {
  if (event.target === sheet) sheet.close();
});
