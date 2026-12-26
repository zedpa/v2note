const query = new URLSearchParams(location.search);
const variant = query.get('variant') === 'thread' ? 'thread' : 'folio';
const root = document.documentElement;
root.dataset.variant = variant;
root.dataset.embedded = String(query.get('embed') === '1');
const media = matchMedia('(prefers-reduced-motion: reduce)');
let labReduced = query.get('reduced') === '1' || query.get('reduced') === 'true';
const reduced = () => labReduced || media.matches;
window.addEventListener('message', (event) => {
  if (event.origin !== location.origin || event.source !== window.parent || event.data?.type !== 'interaction-lab:settings') return;
  if (typeof event.data.settings?.reduced === 'boolean') {
    labReduced = event.data.settings.reduced;
    if (reduced()) dayAnimation?.cancel();
  }
});
media.addEventListener('change', () => {
  if (reduced()) dayAnimation?.cancel();
});

const $ = (selector) => document.querySelector(selector);
const element = (tag, value, className) => {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  if (className) node.className = className;
  return node;
};
$('.studio').href = '/studio?scene=journal-' + variant;
const days = [
  [{ id: 'sample-river', time: '08:40', title: '沿河走了二十分钟', text: '早餐后绕到河边走了一段。风很凉，路上几乎没人。走到桥下时，终于想清楚明天开会要先讲哪件事。\n\n河边的路灯刚熄，水面还留着几块淡黄的反光。桥洞里有人练笛，隔着很远只听得见几个音。走到旧码头，看到早班的船已经解开缆绳，照着往常的时刻慢慢离岸。\n\n想留住这样的早晨。周四也早一点出门，带上小本子，把沿途听到、看到的事情记一两句。然后去图书馆，把借来的两本书还了，再挑一本可以放在桌上慢慢读的。', source: '文字' },
   { id: 'sample-library', time: '12:20', title: '午休时写下的书单', text: '午休翻了两页借来的书，看到一句想抄下来的话。把书签挪到那一页，提醒自己晚上再读一遍。', source: '文字' },
   { id: 'sample-bridge', time: '18:25', title: '桥下的笛声', text: '傍晚回家又经过那座桥。早上听见的那几声笛子，到了晚上还能想起来。', source: '语音' }],
  [{ id: 'sample-desk', time: '20:15', title: '给书桌腾出一块空地', text: '把桌上的旧发票和便签收进抽屉，留了一盏台灯和正在读的书。下班回来坐下来读了十几页，比刷手机轻松。', source: '文字' }],
  [{ id: 'sample-bread', time: '17:55', title: '面包店的最后一只肉桂卷', text: '傍晚路过街角的面包店，买到最后一只肉桂卷。店员说以后周五会多做一盘，我顺手记下了营业时间。', source: '文字' }],
];
const dateFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
const weekdayFormat = new Intl.DateTimeFormat('zh-CN', { weekday: 'long' });
const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dateEl = $('[data-date]');
const entries = $('[data-entries]');
const timeline = $('[data-timeline]');
const timePoints = $('[data-time-points]');
const reader = $('[data-reader]');
const composer = $('[data-composer]');
const note = $('#new-note');
const day = $('.day');
const prev = $('[data-prev-day]');
const next = $('[data-next-day]');
const today = $('[data-today]');
let offset = 0;
let dayAnimation;

function openReader(record) {
  $('#reader-title').textContent = record.title;
  $('[data-reader-meta]').textContent = dateEl.textContent + ' · ' + record.time + ' · ' + record.source;
  $('[data-reader-text]').textContent = record.text;
  reader.showModal();
  reader.scrollTop = 0;
}
function drawEntry(record) {
  const article = element('article');
  article.id = record.id;
  const button = element('button', '', 'entry');
  button.type = 'button';
  button.dataset.entry = record.id;
  button.setAttribute('aria-label', record.title + '，查看全文');
  // A button accepts phrasing content. The heading supplies heading semantics.
  const title = element('span', record.title, 'entry-title');
  title.setAttribute('role', 'heading');
  title.setAttribute('aria-level', '2');
  const meta = element('span', '', 'meta');
  const time = element('time', record.time);
  time.dateTime = record.time;
  meta.append(time, ' · ');
  if (record.source === '语音') {
    const wave = element('span', '', 'voice-wave');
    wave.setAttribute('aria-hidden', 'true');
    wave.append(...Array.from({ length: 4 }, () => element('i')));
    meta.append(wave);
  }
  meta.append(record.source);
  const excerpt = variant === 'thread' ? record.text.split('\n\n')[0] : record.text;
  button.append(meta, title, element('span', excerpt, 'prose'));
  if (variant === 'thread') {
    button.append(element('span', '阅读全文 ↗', 'expand'));
  }
  button.addEventListener('click', () => openReader(record));
  article.append(button);
  return article;
}
function setPosition(index) {
  timeline.value = index;
  const records = days[offset];
  timeline.setAttribute('aria-valuetext', records[index].time + ' ' + records[index].title);
  for (const [pointIndex, point] of Array.from(timePoints.children).entries()) {
    point.setAttribute('aria-current', String(pointIndex === index));
    if (variant !== 'thread') continue;
    const record = records[pointIndex];
    const article = entries.children[pointIndex];
    const selected = pointIndex === index;
    article.dataset.selected = String(selected);
    const prose = article.querySelector('.prose');
    const firstParagraph = record.text.split('\n\n')[0];
    const summary = firstParagraph.length > 52 ? firstParagraph.slice(0, 51) + '…' : firstParagraph;
    prose.textContent = selected ? record.text : summary;
  }
}
function locate(index) {
  setPosition(index);
  entries.children[index].scrollIntoView({ behavior: reduced() ? 'instant' : 'smooth', block: 'nearest' });
}
function render(direction = 0) {
  dayAnimation?.cancel();
  const date = new Date();
  date.setDate(date.getDate() - offset);
  $('[data-calendar]').textContent = dateFormat.format(date);
  $('[data-weekday]').textContent = weekdayFormat.format(date);
  dateEl.dateTime = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0')).join('-');
  prev.disabled = offset === days.length - 1;
  next.disabled = offset === 0;
  today.setAttribute('aria-current', offset === 0 ? 'date' : 'false');
  const records = days[offset];
  day.dataset.light = Number(records[0].time.slice(0, 2)) >= 17 ? 'evening' : 'morning';
  day.dataset.illustrated = String(offset === 0);
  entries.replaceChildren(...records.map(drawEntry));
  timePoints.replaceChildren(...records.map((record, index) => {
    const point = element('button', record.time);
    point.type = 'button';
    point.dataset.timePoint = record.id;
    point.title = '定位 · ' + record.title;
    point.addEventListener('click', () => locate(index));
    return point;
  }));
  timeline.max = records.length - 1;
  timeline.disabled = records.length === 1;
  setPosition(0);
  if (direction) window.scrollTo({ top: 0, behavior: 'instant' });
  if (direction && !reduced()) {
    const shift = variant === 'folio' ? 'translateX(' + direction * 14 + 'px) rotateY(' + direction * -5 + 'deg)' : 'translateY(7px)';
    dayAnimation = day.animate([{ opacity: .3, transform: shift }, { opacity: 1, transform: 'none' }],
      { duration: 340, easing: 'cubic-bezier(.2,.65,.24,1)' });
  }
}
function selectDay(index) {
  if (index < 0 || index >= days.length || index === offset) return;
  const direction = Math.sign(index - offset);
  offset = index;
  render(direction);
}
let touchStart;
$('.dates').addEventListener('touchstart', (event) => {
  touchStart = event.touches.length === 1 ? event.touches[0] : undefined;
}, { passive: true });
$('.dates').addEventListener('touchend', (event) => {
  if (touchStart && event.changedTouches.length === 1) {
    const touch = event.changedTouches[0];
    const dx = touch.clientX - touchStart.clientX;
    const dy = touch.clientY - touchStart.clientY;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.4) selectDay(offset + Math.sign(dx));
  }
  touchStart = undefined;
}, { passive: true });
prev.addEventListener('click', () => selectDay(offset + 1));
next.addEventListener('click', () => selectDay(offset - 1));
today.addEventListener('click', () => selectDay(0));
timeline.addEventListener('input', () => locate(Number(timeline.value)));
document.addEventListener('keydown', (event) => {
  if (reader.open || composer.open || event.target === timeline || event.altKey || event.metaKey || event.ctrlKey) return;
  if (event.key === 'ArrowLeft') selectDay(offset + 1);
  if (event.key === 'ArrowRight') selectDay(offset - 1);
});
$('[data-close-reader]').addEventListener('click', () => reader.close());
$('[data-font]').addEventListener('click', (event) => {
  const isLarge = root.dataset.large !== 'true';
  root.dataset.large = String(isLarge);
  event.currentTarget.setAttribute('aria-pressed', String(isLarge));
  event.currentTarget.textContent = isLarge ? '标准字' : '大字';
});
$('[data-write]').addEventListener('click', () => {
  composer.showModal();
  note.focus();
});
$('[data-cancel-write]').addEventListener('click', () => composer.close());
$('[data-save-note]').addEventListener('click', () => {
  const content = note.value.trim();
  if (!content) {
    note.setCustomValidity('请先写下一句话。');
    note.reportValidity();
    return;
  }
  const records = days[offset];
  const record = { id: 'note-' + offset + '-' + records.length, title: '随手记', text: content, time: timeFormat.format(new Date()), source: '文字' };
  records.push(record);
  records.sort((first, second) => first.time.localeCompare(second.time));
  composer.close();
  $('[data-write-form]').reset();
  render();
  locate(records.indexOf(record));
});
note.addEventListener('input', () => note.setCustomValidity(''));
render();



