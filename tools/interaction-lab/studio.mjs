import { scenes } from './catalog.mjs';
import { concepts, conceptFor, defaultConcept } from './concepts.mjs';
import { jumpToScene } from './jump.mjs';
import { createAudition, listenForAudition } from './audition.mjs';

const select = (id) => document.getElementById(id);
const frame = select('scene-frame');
const compareFrame = select('compare-frame');
const frameStatus = select('frame-status');
const library = select('library');
const search = select('find-scene');
const list = select('scene-list');
const topics = select('topic-nav');
const mode = select('feel-mode');
const sound = select('studio-sound');
const haptics = select('studio-haptics');
const reduced = select('studio-reduced');
const tone = select('sound-tone');
const volume = select('sound-volume');
const clickAudition = select('click-audition');
const feedback = select('scene-feedback');
const feedbackStatus = select('feedback-status');
const manualLink = select('manual-link');
const compact = window.matchMedia('(max-width: 760px)');
const comparisonWidth = window.matchMedia('(min-width: 1080px)');
const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
const devices = [...document.querySelectorAll('input[name="device"]')];
let scene;
let concept;
let comparing = false;
let comparisonScene;
let frameScene;
let localReference;
let navigation;
let loadTimer;
let embeddedAudition;
const audition = createAudition();

const getOptions = () => ({
  mode: mode.value,
  sound: sound.checked,
  haptics: haptics.checked,
  reduced: reduced.checked,
  tone: tone.value,
  volume: Number(volume.value) / 100,
  clickAudition: clickAudition.checked,
});
const feedbackKey = () => `interaction-lab:feedback:${scene.id}`;
const conceptKey = () => `interaction-lab:concept:${concept.id}`;
const sceneFor = (id) => scenes.find((entry) => entry.id === id);
const variantFor = (id) => concept?.variants.find((variant) => variant.scene === id);

for (const topic of concepts) {
  const link = document.createElement('a');
  link.href = `/studio?scene=${topic.variants[0].scene}`;
  link.dataset.topic = topic.id;
  link.textContent = topic.title;
  topics.append(link);
}

function renderNavigation() {
  const query = search.value.trim().toLowerCase();
  const groups = new Map();
  for (const entry of scenes) {
    if (!`${entry.label} ${entry.group} ${entry.id} ${entry.hint}`.toLowerCase().includes(query)) continue;
    if (!groups.has(entry.group)) groups.set(entry.group, []);
    groups.get(entry.group).push(entry);
  }
  list.replaceChildren();
  for (const [group, entries] of groups) {
    const heading = document.createElement('h3');
    heading.textContent = group;
    list.append(heading);
    for (const entry of entries) {
      const link = document.createElement('a');
      link.className = 'scene-link';
      link.href = `/studio?scene=${entry.id}`;
      link.dataset.scene = entry.id;
      link.textContent = entry.label;
      if (entry === scene) link.setAttribute('aria-current', 'page');
      list.append(link);
    }
  }
  select('empty-search').hidden = groups.size > 0;
}

function readLocation() {
  const params = new URL(location.href).searchParams;
  const requested = params.get('mode');
  mode.value = ['soft', 'crisp', 'playful'].includes(requested) ? requested : 'crisp';
  sound.checked = params.get('sound') !== '0';
  haptics.checked = params.get('haptics') !== '0';
  reduced.checked = params.has('reduced') ? params.get('reduced') === '1' : motionPreference.matches;
  const requestedTone = params.get('tone');
  tone.value = ['clear', 'wood', 'soft'].includes(requestedTone) ? requestedTone : 'wood';
  const requestedVolume = Number(params.get('volume') ?? 0.5);
  volume.value = Number.isFinite(requestedVolume) ? Math.round(Math.max(0, Math.min(requestedVolume, 1)) * 100) : 50;
  clickAudition.checked = params.get('click-audition') === '1';
  select('volume-value').value = `${volume.value}%`;
  const device = devices.find((option) => option.value === params.get('device')) ?? devices[1];
  device.checked = true;
  comparing = comparisonWidth.matches && params.get('compare') === '1';
  return sceneFor(params.get('scene')) ?? sceneFor(defaultConcept.variants[0].scene);
}

function currentLink() {
  const url = new URL('/studio', location.href);
  url.searchParams.set('scene', scene.id);
  url.searchParams.set('mode', mode.value);
  url.searchParams.set('device', compact.matches ? 'auto' : devices.find((option) => option.checked).value);
  url.searchParams.set('sound', sound.checked ? '1' : '0');
  url.searchParams.set('haptics', haptics.checked ? '1' : '0');
  url.searchParams.set('reduced', reduced.checked ? '1' : '0');
  url.searchParams.set('tone', tone.value);
  url.searchParams.set('volume', getOptions().volume);
  if (clickAudition.checked) url.searchParams.set('click-audition', '1');
  if (comparing) url.searchParams.set('compare', '1');
  return url;
}

function renderDevice() {
  const pc = devices.find((option) => option.value === 'pc');
  const mobileScene = scene.path.startsWith('/?preview=1');
  pc.disabled = mobileScene || comparing;
  pc.parentElement.title = mobileScene ? '原版移动工作区使用手机视窗' : comparing ? '并排比较使用相同的手机宽度' : '';
  if (pc.disabled && pc.checked) devices.find((option) => option.value === '390').checked = true;
  const choice = devices.find((option) => option.checked).value;
  const device = select('device');
  const desktop = !compact.matches && choice === 'pc' && !comparing;
  device.toggleAttribute('data-desktop', desktop);
  document.querySelector('.workspace').toggleAttribute('data-pc', desktop);
  select('preview-board').style.setProperty('--device-width', desktop ? '100%' : `${Number(choice) + 12}px`);
}

function syncFrame(activeFrame, activeScene) {
  const options = getOptions();
  try {
    const target = activeFrame.contentWindow;
    if (target.location.origin !== location.origin) return;
    if (activeScene.sample) {
      if (activeScene.id === 'swipe') target.document.documentElement.dataset.studioEmbedded = '';
      target.postMessage({ type: 'interaction-lab:settings', settings: options }, location.origin);
    } else {
      target.__labSetOptions?.(options);
    }
  } catch {
    // The frame can briefly be between documents when a scene changes.
  }
}

function syncOptions() {
  if (frameScene) syncFrame(frame, frameScene);
  if (comparisonScene) syncFrame(compareFrame, comparisonScene);
  updateFullscreen();
}

function sceneUrl(entry, embedded) {
  const url = new URL(entry.path, location.href);
  if (entry.sample) {
    const options = getOptions();
    if (embedded) url.searchParams.set('embed', '1');
    url.searchParams.set('mode', options.mode);
    url.searchParams.set('tone', options.tone);
    url.searchParams.set('volume', options.volume);
    for (const key of ['sound', 'haptics', 'reduced']) {
      url.searchParams.set(key, options[key] ? '1' : '0');
    }
  }
  return url;
}

function updateFullscreen() {
  const link = select('concept-fullscreen');
  link.hidden = !concept || !scene.sample;
  if (!link.hidden) link.href = sceneUrl(scene, false).href;
}

function renderConcept(previous) {
  for (const link of topics.children) {
    if (link.dataset.topic === concept?.id) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const section = select('concept');
  const panel = select('concept-notes');
  const choiceSlot = select(concept ? 'concept-device-slot' : 'scene-device-slot');
  const choices = select('devices');
  if (choices.parentElement !== choiceSlot) choiceSlot.append(choices);
  section.hidden = panel.hidden = !concept;
  document.querySelector('.preview').toggleAttribute('data-concept', Boolean(concept));
  document.querySelector('.preview').setAttribute('aria-labelledby', concept ? 'concept-title concept-goal' : 'scene-title');
  if (!concept) return;

  select('concept-title').textContent = concept.title;
  select('concept-goal').textContent = concept.goal;
  const variant = variantFor(scene.id);
  const nav = select('concept-variants');
  nav.style.setProperty('--variant-count', concept.variants.length);
  nav.replaceChildren(...concept.variants.map((item) => {
    const link = document.createElement('a');
    link.href = `/studio?scene=${item.scene}`;
    link.dataset.conceptScene = item.scene;
    link.textContent = item.label;
    if (item.scene === scene.id) link.setAttribute('aria-current', 'page');
    return link;
  }));
  select('concept-play').textContent = variant.play;
  const inspiration = select('concept-inspiration');
  const referenceLabel = document.createElement('p');
  referenceLabel.className = 'muted';
  referenceLabel.textContent = variant.inspiration;
  inspiration.replaceChildren(referenceLabel);
  for (const reference of variant.references ?? []) {
    const link = document.createElement('a');
    link.href = reference.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = `${reference.label} ↗`;
    inspiration.append(link);
  }
  if (previous !== concept) {
    clearLocalReference();
    select('concept-status').textContent = '';
    let notes = {};
    try {
      notes = JSON.parse(localStorage.getItem(conceptKey()) ?? '{}') ?? {};
    } catch {
      select('concept-status').textContent = '当前无法读取本地专题笔记。';
    }
    select('concept-effect').value = notes.effect ?? '';
    select('concept-reference').value = notes.reference ?? '';
  }
  updateFullscreen();
}

function comparisonFor(active) {
  const preferred = variantFor(active.id)?.compareWith;
  if (preferred) return sceneFor(preferred);
  return concept?.variants.map(({ scene: id }) => sceneFor(id))
    .find((entry) => entry.sample && entry !== active);
}

function renderComparison(reload = false) {
  const primary = frameScene ?? scene;
  const available = scene.sample && comparisonFor(primary);
  const button = select('compare-concepts');
  button.hidden = !available || !comparisonWidth.matches;
  if (button.hidden) comparing = false;
  button.setAttribute('aria-pressed', String(comparing));
  button.textContent = comparing ? '退出并排' : '并排比较';
  const next = comparing ? available : undefined;
  select('comparison').hidden = !next;
  select('comparison-primary').hidden = !next;
  select('preview-board').toggleAttribute('data-comparing', Boolean(next));
  document.querySelector('.workspace').toggleAttribute('data-comparing', Boolean(next));
  if (next) {
    select('comparison-primary').textContent = variantFor(primary.id).label;
    select('comparison-caption').textContent = variantFor(next.id).label;
    compareFrame.title = `${next.label}对照预览`;
    if (next !== comparisonScene || reload) compareFrame.src = sceneUrl(next, true).href;
  } else if (comparisonScene) {
    compareFrame.removeAttribute('src');
  }
  comparisonScene = next;
}

function loadScene() {
  navigation?.abort();
  embeddedAudition = undefined;
  navigation = new AbortController();
  window.clearTimeout(loadTimer);
  const url = sceneUrl(scene, true);
  frameScene = scene;
  frame.title = `${scene.label}预览`;
  frameStatus.textContent = '正在加载预览…';
  frame.src = url.href;
  renderComparison(true);
  loadTimer = window.setTimeout(() => {
    frameStatus.textContent = '预览加载较慢。可以重置场景后再试。';
  }, 10000);
}

function showScene(entry, push = false) {
  const previous = concept;
  scene = entry;
  concept = conceptFor(scene.id);
  if (!scene.sample || !concept || !comparisonWidth.matches) comparing = false;
  const reuse = comparing && comparisonWidth.matches && concept && concept === previous
    && (entry === frameScene || (entry === comparisonScene && comparisonFor(entry) === frameScene));
  renderConcept(previous);
  if (reuse) renderComparison();
  renderDevice();
  if (push) history.pushState(null, '', currentLink());
  select('scene-title').textContent = scene.label;
  select('scene-group').textContent = scene.group;
  select('scene-hint').textContent = scene.hint;
  select('scene-limit').textContent = scene.sample
    ? '独立样例，状态可通过重置恢复。'
    : scene.path.startsWith('/?preview=1')
      ? '原版移动工作区使用手机视窗。可在「独立写作页」试用 PC 布局。'
      : '原版界面的隔离预览。使用样例数据，真实账号、外部服务和系统权限不可用。';
  select('option-limit').textContent = scene.sample
    ? '触感取决于当前浏览器与设备。'
    : '独立试听只在预览工作台播放，不改变产品音效或麦克风。';
  mode.disabled = !scene.sample;
  reduced.disabled = !scene.sample;
  select('click-audition-row').hidden = scene.sample || scene.path.startsWith('/capture/');
  feedbackStatus.textContent = '';
  manualLink.hidden = true;
  try {
    feedback.value = localStorage.getItem(feedbackKey()) ?? '';
  } catch {
    feedback.value = '';
    feedbackStatus.textContent = '当前浏览器无法读取本地反馈。';
  }
  renderNavigation();
  if (!reuse) loadScene();
}

frame.addEventListener('load', async () => {
  if (!navigation) return;
  const { signal } = navigation;
  const activeScene = frameScene;
  try {
    const target = frame.contentWindow;
    if (target.location.href === 'about:blank') return;
    if (target.location.origin !== location.origin) {
      frameStatus.textContent = '预览已离开本地地址；可重置场景。';
      return;
    }
    const expected = new URL(activeScene.path, location.href);
    if (target.location.pathname !== expected.pathname && target.location.pathname !== `${expected.pathname}/`) {
      window.clearTimeout(loadTimer);
      frameStatus.textContent = '原版页面打开了另一个入口；可重置场景。';
      return;
    }
    const actual = new URL(target.location.href);
    if (['preview', 'variant'].some((key) => actual.searchParams.get(key) !== expected.searchParams.get(key))) return;
    window.clearTimeout(loadTimer);
    syncOptions();
    if (!activeScene.sample && !activeScene.path.startsWith('/capture/')) {
      embeddedAudition = listenForAudition(target, getOptions, signal);
    }
    frameStatus.textContent = activeScene.jump ? '正在定位到场景…' : '';
    const opened = await jumpToScene(frame, activeScene.jump, signal);
    if (signal.aborted) return;
    syncOptions();
    frameStatus.textContent = opened ? '' : '暂未找到入口，可按试玩提示在预览内手动打开。';
  } catch {
    window.clearTimeout(loadTimer);
    if (!signal.aborted) frameStatus.textContent = '当前页面无法显示在工作台内。';
  }
});

compareFrame.addEventListener('load', () => {
  if (comparisonScene) syncFrame(compareFrame, comparisonScene);
});

select('concept-variants').addEventListener('click', (event) => {
  const link = event.target.closest('[data-concept-scene]');
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const entry = sceneFor(link.dataset.conceptScene);
  if (entry !== scene) {
    showScene(entry, true);
    select('concept-variants').querySelector('[aria-current="page"]')?.focus();
  }
});
topics.addEventListener('click', (event) => {
  const link = event.target.closest('[data-topic]');
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const topic = concepts.find(({ id }) => id === link.dataset.topic);
  if (topic === concept) return;
  showScene(sceneFor(topic.variants[0].scene), true);
  if (compact.matches) library.open = false;
});
select('compare-concepts').addEventListener('click', () => {
  comparing = !comparing;
  if (frameScene !== scene && !comparing) loadScene();
  else renderComparison();
  renderDevice();
  history.replaceState(null, '', currentLink());
});
comparisonWidth.addEventListener('change', () => {
  if (comparing && !comparisonWidth.matches && frameScene !== scene) {
    comparing = false;
    loadScene();
  } else {
    renderComparison();
  }
  renderDevice();
  history.replaceState(null, '', currentLink());
});

list.addEventListener('click', (event) => {
  const link = event.target.closest('[data-scene]');
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const entry = scenes.find((item) => item.id === link.dataset.scene);
  if (entry !== scene) showScene(entry, true);
  if (compact.matches) {
    library.open = false;
    window.scrollTo(0, 0);
  }
});
search.addEventListener('input', renderNavigation);
select('reset-scene').addEventListener('click', loadScene);
select('devices').addEventListener('change', () => {
  renderDevice();
  history.replaceState(null, '', currentLink());
});
function syncControls() {
  syncOptions();
  history.replaceState(null, '', currentLink());
}

for (const control of [mode, sound, haptics, reduced, clickAudition]) {
  control.addEventListener('change', () => {
    if (!sound.checked || !clickAudition.checked) embeddedAudition?.stop();
    syncControls();
  });
}
tone.addEventListener('change', (event) => {
  syncControls();
  audition.play(event, getOptions());
});
volume.addEventListener('input', () => {
  select('volume-value').value = `${volume.value}%`;
  syncControls();
});
volume.addEventListener('change', (event) => audition.play(event, getOptions()));
select('play-sound').addEventListener('click', (event) => audition.play(event, getOptions()));
motionPreference.addEventListener('change', ({ matches }) => {
  reduced.checked = matches;
  syncOptions();
  history.replaceState(null, '', currentLink());
});
compact.addEventListener('change', ({ matches }) => {
  library.open = !matches;
  renderDevice();
});
window.addEventListener('popstate', () => { showScene(readLocation()); });
select('save-feedback').addEventListener('click', () => {
  if (!feedback.value.trim()) {
    feedbackStatus.textContent = '请输入反馈内容。已有反馈仍保存在本地。';
    return;
  }
  try {
    localStorage.setItem(feedbackKey(), feedback.value);
    feedbackStatus.textContent = '已保存在当前浏览器。';
  } catch {
    feedbackStatus.textContent = '本地保存失败，文字仍保留在输入框。';
  }
});
async function copy(content, successMessage) {
  try {
    await navigator.clipboard.writeText(content);
    feedbackStatus.textContent = successMessage;
    manualLink.hidden = true;
  } catch {
    manualLink.value = content;
    manualLink.hidden = false;
    manualLink.select();
    feedbackStatus.textContent = '请选择并复制内容。';
  }
}
select('copy-link').addEventListener('click', () => copy(currentLink().href, '复现链接已复制。'));

function conceptNotes() {
  return {
    effect: select('concept-effect').value.trim(),
    reference: select('concept-reference').value.trim(),
  };
}

select('save-concept-notes').addEventListener('click', () => {
  try {
    localStorage.setItem(conceptKey(), JSON.stringify(conceptNotes()));
    select('concept-status').textContent = '已保存，可在本专题的其他方案查看。';
  } catch {
    select('concept-status').textContent = '保存失败，文字仍在当前输入框。';
  }
});

function clearLocalReference() {
  if (localReference) URL.revokeObjectURL(localReference);
  localReference = undefined;
  select('concept-local-file').value = '';
  const preview = select('concept-local-preview');
  preview.replaceChildren();
  preview.hidden = true;
  select('clear-concept-local').hidden = true;
}

select('concept-local-file').addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  const video = file.type.startsWith('video/');
  if (!video && !file.type.startsWith('image/')) {
    select('concept-status').textContent = '请选择图像或视频文件。';
    return;
  }
  clearLocalReference();
  localReference = URL.createObjectURL(file);
  const media = document.createElement(video ? 'video' : 'img');
  if (video) {
    media.controls = true;
    media.playsInline = true;
    media.preload = 'metadata';
  } else {
    media.alt = '本地参考图';
  }
  media.src = localReference;
  const preview = select('concept-local-preview');
  preview.replaceChildren(media);
  preview.hidden = false;
  select('clear-concept-local').hidden = false;
  select('concept-status').textContent = '';
});
select('clear-concept-local').addEventListener('click', clearLocalReference);
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) clearLocalReference();
});

select('copy-feedback').addEventListener('click', () => {
  const message = feedback.value.trim();
  const notes = concept ? conceptNotes() : {};
  if (!message && !notes.effect && !notes.reference) {
    feedbackStatus.textContent = '先写下反馈，再复制。';
    return;
  }
  const onOff = (enabled) => enabled ? '开' : '关';
  const choice = compact.matches ? '自适应' : devices.find((option) => option.checked).value;
  const settings = [
    `设备 ${choice}`, `手感 ${mode.selectedOptions[0].textContent}`, `音效 ${onOff(sound.checked)}`,
    `音色 ${tone.selectedOptions[0].textContent}`, `音量 ${volume.value}%`, `触感 ${onOff(haptics.checked)}`,
    `减少动态 ${onOff(reduced.checked)}`, `原版点击试听 ${onOff(clickAudition.checked)}`,
  ];
  const variant = variantFor(scene.id);
  const context = variant ? [
    `目标｜${concept.title} · ${concept.goal}`,
    `方案｜${variant.label}`,
    `灵感｜${[variant.inspiration, ...(variant.references ?? []).map(({ url }) => url)].join(' · ')}`,
    ...(notes.effect ? [`想要的效果｜${notes.effect}`] : []),
    ...(notes.reference ? [`参考｜${notes.reference}`] : []),
  ] : [`场景｜${scene.label}`];
  copy([...context, `设置｜${settings.join(' · ')}`, ...(message ? [`反馈｜${message}`] : []), `链接｜${currentLink().href}`].join('\n'), '场景反馈已复制。');
});

library.open = !compact.matches;
showScene(readLocation());
