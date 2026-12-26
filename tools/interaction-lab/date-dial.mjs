const shortWeek = new Intl.DateTimeFormat('zh-CN', { weekday: 'short', timeZone: 'UTC' });
const longWeek = new Intl.DateTimeFormat('zh-CN', { weekday: 'long', timeZone: 'UTC' });
const monthDay = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', timeZone: 'UTC' });
const fullDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long', timeZone: 'UTC' });
const asDate = (day) => new Date(`${day}T00:00:00Z`);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function mount(host, api) {
  host.innerHTML = `
    <section class="dial-variant" aria-label="日期唱盘">
      <header class="dial-heading">
        <div><h1>日期唱盘</h1><p>拨动日期，挑个空日。</p></div>
        <button type="button" data-today>今天</button>
      </header>
      <div class="dial-readout">
        <div><strong class="dial-date"></strong><span class="dial-week"></span></div>
        <button type="button" data-free>找空日 <span aria-hidden="true">↗</span></button>
      </div>
      <div class="dial-wheel" data-dial role="group" aria-label="日期唱盘，左右方向键切换">
        <div class="dial-grooves" aria-hidden="true"></div>
        <div class="dial-scale" aria-hidden="true"></div>
        <div class="dial-index" aria-hidden="true"></div>
        <div class="dial-slots"></div>
      </div>
      <div class="dial-caption"><span>左右拨动 · 轻点选日</span><span class="dial-workload" aria-live="polite"></span></div>
      <section class="dial-agenda" aria-label="所选日期的安排">
        <div class="dial-agenda-heading"><h2>当天安排</h2><button type="button" data-add aria-label="新增待办">＋ <span>新增</span></button></div>
        <div class="dial-tasks"></div>
      </section>
    </section>
  `;
  const view = host.querySelector('.dial-variant');
  const wheel = host.querySelector('[data-dial]');
  const dateLabel = host.querySelector('.dial-date');
  const weekLabel = host.querySelector('.dial-week');
  const workload = host.querySelector('.dial-workload');
  const slots = host.querySelector('.dial-slots');
  const findFree = host.querySelector('[data-free]');
  const today = host.querySelector('[data-today]');
  const add = host.querySelector('[data-add]');
  const scale = host.querySelector('.dial-scale');
  const removeTasks = api.mountTasks(host.querySelector('.dial-tasks'));
  const events = new AbortController();
  const listener = { signal: events.signal };
  for (let index = 0; index <= 64; index++) {
    const tick = document.createElement('i');
    const position = (index - 32) / 32;
    tick.style.setProperty('--tick-x', `${50 + position * 46}%`);
    tick.style.setProperty('--tick-y', `${8 + 58 * position ** 2 + 10 * position ** 6}px`);
    tick.style.setProperty('--tick-angle', `${position * 31}deg`);
    tick.dataset.rank = index % 8 === 0 ? 'major' : index % 4 === 0 ? 'mid' : 'minor';
    scale.append(tick);
  }
  const buttons = Array.from({ length: 7 }, (_, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'dial-slot';
    button.innerHTML = '<span class="dial-slot-week"></span><strong></strong><span class="dial-activity" aria-hidden="true"><i></i><i></i><i></i></span>';
    button.style.setProperty('--slot', index - 3);
    slots.append(button);
    return button;
  });
  let pointer;
  let suppressClick = false;
  let clickReset;
  let renderedDay;
  let frame;

  function paintDates(center) {
    for (const [index, button] of buttons.entries()) {
      const offset = index - 3;
      const day = api.shift(center, offset);
      const booked = api.tasks(day).length;
      const signature = `${day}:${booked}`;
      if (button.dataset.signature === signature) continue;
      button.dataset.signature = signature;
      const date = asDate(day);
      button.dataset.date = day;
      button.dataset.todayMark = String(day === api.today);
      button.setAttribute('aria-pressed', String(offset === 0));
      button.setAttribute('aria-label', `${fullDate.format(date)}，${booked ? `${booked} 项安排` : '空日'}`);
      button.tabIndex = offset === 0 ? 0 : -1;
      button.children[0].textContent = shortWeek.format(date);
      button.children[1].textContent = date.getUTCDate();
      button.dataset.load = Math.min(3, booked);
    }
  }

  function paintPosition(fraction = 0) {
    wheel.style.setProperty('--slide', fraction);
    for (const [index, button] of buttons.entries()) {
      const offset = index - 3;
      const distance = Math.abs(offset + fraction);
      button.style.setProperty('--height', `${Math.min(44, distance * distance * 4.3)}px`);
      button.style.setProperty('--tilt', `${(offset + fraction) * 2.3}deg`);
    }
  }

  function queuePosition() {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      paintPosition(pointer?.fraction);
    });
  }

  function render() {
    const selected = api.selected;
    const tasks = api.tasks(selected);
    const pending = tasks.filter((task) => !task.done).length;
    view.dataset.reduced = String(Boolean(api.options().reduced));
    if (selected !== renderedDay) {
      const date = asDate(selected);
      dateLabel.textContent = monthDay.format(date);
      weekLabel.textContent = selected === api.today ? `${longWeek.format(date)} · 今天` : longWeek.format(date);
      if (!pointer) findFree.removeAttribute('data-no-free');
      renderedDay = selected;
    }
    const status = tasks.length === 0 ? '当天空闲' : pending ? `${pending} 项待办` : '安排均已完成';
    if (workload.textContent !== status) workload.textContent = status;
    paintDates(selected);
  }
  const unsubscribe = api.subscribe(render);
  render();
  paintPosition();

  function select(day, event, focus = false) {
    api.select(day, event);
    if (focus) buttons[3].focus({ preventScroll: true });
  }

  wheel.addEventListener('click', (event) => {
    const button = event.target.closest('[data-date]');
    if (button && (!suppressClick || event.detail === 0)) select(button.dataset.date, event, true);
  }, listener);
  wheel.addEventListener('keydown', (event) => {
    if (event.key === 'Home') {
      event.preventDefault();
      select(api.today, event, true);
      return;
    }
    const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -7, PageDown: 7 }[event.key];
    if (!step) return;
    event.preventDefault();
    select(api.shift(api.selected, step), event, true);
  }, listener);

  wheel.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || pointer) return;
    pointer = {
      id: event.pointerId, x: event.clientX, y: event.clientY, lastX: event.clientX,
      time: event.timeStamp, velocity: 0, step: 0, fraction: 0, start: api.selected, dragging: false,
    };
  }, listener);

  wheel.addEventListener('pointermove', (event) => {
    if (pointer?.id !== event.pointerId) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    if (!pointer.dragging) {
      if (Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) {
        pointer = undefined;
        return;
      }
      if (Math.abs(dx) <= 8) return;
      pointer.dragging = true;
      wheel.dataset.dragging = '';
      wheel.setPointerCapture(event.pointerId);
    }
    const spacing = wheel.clientWidth / 7.4;
    const distance = -dx / spacing;
    const step = Math.round(distance);
    const elapsed = event.timeStamp - pointer.time;
    const movingSpeed = elapsed > 0 ? (pointer.lastX - event.clientX) / elapsed : 0;
    pointer.velocity = elapsed < 75 ? movingSpeed : 0;
    pointer.lastX = event.clientX;
    pointer.time = event.timeStamp;
    pointer.fraction = step - distance;
    if (step !== pointer.step) {
      pointer.step = step;
      select(api.shift(pointer.start, step), event);
    }
    queuePosition();
  }, listener);

  function stop(event, canceled = false) {
    if (pointer?.id !== event.pointerId) return;
    const gesture = pointer;
    pointer = undefined;
    if (!gesture.dragging) return;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    delete wheel.dataset.dragging;
    suppressClick = true;
    window.clearTimeout(clickReset);
    clickReset = window.setTimeout(() => { suppressClick = false; }, 250);
    if (canceled) {
      select(gesture.start);
    } else {
      const spacing = wheel.clientWidth / 7.4;
      const distance = (gesture.x - event.clientX) / spacing;
      const projected = event.timeStamp - gesture.time <= 65 && !api.options().reduced
        ? clamp(gesture.velocity * 105 / spacing, -2, 2)
        : 0;
      const target = Math.round(distance + projected);
      const day = api.shift(gesture.start, target);
      if (day !== api.selected) select(day, event);
    }
    paintPosition();
  }
  wheel.addEventListener('pointerup', (event) => stop(event), listener);
  wheel.addEventListener('pointercancel', (event) => stop(event, true), listener);
  wheel.addEventListener('lostpointercapture', (event) => {
    // Taking capture from a touched date button first releases its implicit capture.
    if (event.target === wheel) stop(event, true);
  }, listener);
  wheel.addEventListener('pointerleave', () => {
    if (pointer && !pointer.dragging) pointer = undefined;
  }, listener);

  findFree.addEventListener('click', (event) => {
    for (let offset = 1; offset <= 366; offset++) {
      const day = api.shift(api.selected, offset);
      if (api.tasks(day).length === 0) {
        select(day, event);
        return;
      }
    }
    findFree.dataset.noFree = '';
    workload.textContent = '未来一年没有空日';
  }, listener);
  today.addEventListener('click', (event) => select(api.today, event), listener);
  add.addEventListener('click', () => api.add(), listener);

  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    window.clearTimeout(clickReset);
    events.abort();
    unsubscribe();
    removeTasks?.();
    host.replaceChildren();
  };
}
