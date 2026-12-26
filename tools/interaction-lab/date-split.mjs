const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const settleDamping = { soft: .75, crisp: .5, playful: .38 };
const asDay = (value) => new Date(`${value}T12:00:00Z`);
const toKey = (day) => `${day.getUTCFullYear()}-${String(day.getUTCMonth() + 1).padStart(2, '0')}-${String(day.getUTCDate()).padStart(2, '0')}`;

export function mount(host, api, mountComposer) {
  host.innerHTML = `
    <div class="split">
      <section class="split-upper" data-drag-surface aria-label="待办日历">
        <div class="split-caption">
          <span>待办日历</span><button type="button" data-today>今天</button>
        </div>
        <div class="split-monthline">
          <h1></h1>
          <div class="split-arrows"><button type="button" data-step="-1">‹</button><button type="button" data-step="1">›</button></div>
        </div>
        <div class="split-weekdays" aria-hidden="true">${weekdays.map((day) => `<span>${day}</span>`).join('')}</div>
        <div class="split-calendar" data-calendar><div class="split-days"></div></div>
        <span class="split-paper-grip" aria-hidden="true"></span>
      </section>
      <div class="split-seam" data-drag-surface>
        <button type="button" data-handle aria-controls="split-days" aria-label="展开月历" title="拖动或点按展开月历"><i></i></button>
        <button type="button" data-add><span>＋</span> 添加待办</button>
        <button type="button" data-handle aria-controls="split-days" aria-label="展开月历" title="拖动或点按展开月历"><i></i></button>
      </div>
      <section class="split-lower" aria-label="当天待办">
        <header class="split-shoulder" data-drag-surface>
          <button class="split-lower-grip" type="button" data-handle aria-controls="split-days" aria-label="展开月历"><i></i></button>
          <div class="split-dayline"><h2></h2><span></span></div>
        </header>
        <div class="split-timeline"></div>
      </section>
    </div>`;
  const root = host.querySelector('.split');
  const composer = mountComposer?.(root, api);
  const calendar = root.querySelector('[data-calendar]');
  const grid = root.querySelector('.split-days');
  grid.id = 'split-days';
  const handles = [...root.querySelectorAll('[data-handle]')];
  const arrows = [...root.querySelectorAll('[data-step]')];
  const measureRow = () => parseFloat(getComputedStyle(root).getPropertyValue('--split-row')) || 36;
  let rowHeight = measureRow();
  let rows = 5;
  let weekRow = 0;
  let currentDate;
  let progress = 0;
  let target = 0;
  let velocity = 0;
  let previous;
  let frame = 0;
  let gesture;
  let preventClick = false;
  let handledTap;
  let dampingRatio = .5;

  function paint() {
    const height = rowHeight;
    const visible = Math.max(-.12, progress);
    calendar.style.height = `${Math.max(height * .74, height * (1 + (rows - 1) * visible))}px`;
    grid.style.transform = `translateY(${-weekRow * height * (1 - visible)}px)`;
    grid.style.setProperty('--other-opacity', Math.max(0, Math.min(1, visible * 1.35)));
  }

  function tick(time) {
    frame = 0;
    let remaining = previous === undefined ? 1 / 60 : Math.min(.05, (time - previous) / 1000);
    previous = time;
    const dragging = gesture?.axis === 'vertical';
    const k = dragging ? 900 : 190;
    const damping = 2 * (dragging ? 1 : dampingRatio) * Math.sqrt(k);
    while (remaining > .000001) {
      const dt = Math.min(remaining, 1 / 240);
      velocity += (-k * (progress - target) - damping * velocity) * dt;
      progress += velocity * dt;
      remaining -= dt;
    }
    if (Math.abs(progress - target) < .001 && Math.abs(velocity) < .01) {
      progress = target;
      velocity = 0;
      previous = undefined;
    } else frame = requestAnimationFrame(tick);
    paint();
  }

  function drive(next) {
    target = next;
    if (api.options().reduced) {
      cancelAnimationFrame(frame);
      frame = 0;
      previous = undefined;
      progress = target;
      velocity = 0;
      paint();
    } else if (!frame) frame = requestAnimationFrame(tick);
  }

  function reflect() {
    const expanded = root.dataset.expanded === 'true';
    for (const handle of handles) {
      handle.setAttribute('aria-expanded', String(expanded));
      handle.setAttribute('aria-label', expanded ? '收起月历' : '展开月历');
      handle.title = expanded ? '拖动或点按收起月历' : '拖动或点按展开月历';
    }
    arrows[0].setAttribute('aria-label', expanded ? '上个月' : '上一周');
    arrows[1].setAttribute('aria-label', expanded ? '下个月' : '下一周');
    for (const cell of grid.children) {
      const available = expanded || cell.hasAttribute('data-week');
      cell.disabled = !available;
      cell.setAttribute('aria-hidden', String(!available));
    }
  }

  function setExpanded(open, event) {
    const changed = root.dataset.expanded !== String(open);
    root.dataset.expanded = String(open);
    reflect();
    drive(Number(open));
    if (changed && event && !api.options().reduced) api.feedback(event, open);
  }

  function render() {
    const options = api.options();
    dampingRatio = settleDamping[options.mode] ?? .5;
    const selected = asDay(api.selected);
    const month = selected.getUTCMonth();
    const year = selected.getUTCFullYear();
    const first = new Date(Date.UTC(year, month, 1, 12));
    const lead = (first.getUTCDay() + 6) % 7;
    const length = new Date(Date.UTC(year, month + 1, 0, 12)).getUTCDate();
    rows = Math.ceil((lead + length) / 7);
    weekRow = Math.floor((lead + selected.getUTCDate() - 1) / 7);
    root.querySelector('h1').textContent = `${year} 年 ${month + 1} 月`;
    root.querySelector('h2').textContent = `${month + 1} 月 ${selected.getUTCDate()} 日 · 周${weekdays[(selected.getUTCDay() + 6) % 7]}`;
    const dayTasks = api.tasks();
    const minutes = dayTasks.reduce((total, task) => total + task.duration, 0);
    root.querySelector('.split-dayline span').textContent = minutes ? `${dayTasks.length} 项 · ${minutes} 分钟`
      : dayTasks.length ? `${dayTasks.length} 项` : '暂无待办';
    const retakeFocus = grid.contains(document.activeElement);
    if (currentDate !== api.selected) {
      currentDate = api.selected;
      grid.replaceChildren();
      for (let index = 0; index < rows * 7; index++) {
        const key = api.shift(toKey(first), index - lead);
        const day = asDay(key);
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.date = key;
        button.toggleAttribute('data-adjacent', day.getUTCMonth() !== month);
        button.toggleAttribute('data-week', Math.floor(index / 7) === weekRow);
        button.toggleAttribute('data-current', key === api.today);
        button.setAttribute('aria-label', `${day.getUTCMonth() + 1}月${day.getUTCDate()}日`);
        button.setAttribute('aria-pressed', String(key === api.selected));
        if (key === api.today) button.setAttribute('aria-current', 'date');
        button.innerHTML = `<span>${day.getUTCDate()}</span><i></i>`;
        grid.append(button);
      }
      if (retakeFocus) grid.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
    }
    for (const button of grid.children) button.toggleAttribute('data-busy', api.tasks(button.dataset.date).length > 0);
    reflect();
    if (options.reduced && frame) drive(target);
    else paint();
  }

  function navigate(direction, event, expanded = root.dataset.expanded === 'true') {
    if (!expanded) {
      api.select(api.shift(api.selected, direction * 7), event);
      return;
    }
    const date = asDay(api.selected);
    const month = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + direction, 1, 12));
    const last = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0, 12)).getUTCDate();
    month.setUTCDate(Math.min(date.getUTCDate(), last));
    api.select(toKey(month), event);
  }

  root.dataset.expanded = 'false';
  api.mountTasks(root.querySelector('.split-timeline'));
  api.subscribe(render);
  render();
  function activate(button, event) {
    if (button.hasAttribute('data-handle')) setExpanded(root.dataset.expanded !== 'true', event);
    if (button.hasAttribute('data-add')) {
      if (composer) composer.open();
      else api.add();
    }
    if (button.hasAttribute('data-today')) api.select(api.today, event);
    if (button.dataset.step) navigate(Number(button.dataset.step), event);
    if (button.dataset.date) api.select(button.dataset.date, event);
  }

  root.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (button) activate(button, event);
  });
  grid.addEventListener('keydown', (event) => {
    const days = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (!days || !event.target.dataset.date) return;
    event.preventDefault();
    api.select(api.shift(event.target.dataset.date, days), event);
  });

  root.addEventListener('pointerdown', (event) => {
    preventClick = false;
    handledTap = undefined;
    const surface = event.target.closest('[data-drag-surface]');
    if (!surface || !event.isPrimary || event.button !== 0 || gesture || event.target.closest('.compose-editor')) return;
    const composeTrigger = composer && event.target.closest('[data-add]');
    if (composeTrigger) event.preventDefault();
    gesture = {
      id: event.pointerId, surface, x: event.clientX, y: event.clientY, lastY: event.clientY, time: event.timeStamp,
      origin: progress, open: root.dataset.expanded === 'true', v: 0, axis: null,
      tapButton: composeTrigger || (event.pointerType === 'touch' || event.pointerType === 'pen' ? event.target.closest('button') : null),
    };
    if (composeTrigger) {
      const press = gesture;
      press.hold = setTimeout(() => {
        if (gesture !== press || press.axis) return;
        press.axis = 'record';
        press.surface.setPointerCapture(press.id);
        composer.record();
      }, 350);
    }
  });
  root.addEventListener('click', (event) => {
    if (event.detail === 0) return;
    const duplicate = handledTap && event.timeStamp - handledTap.time < 700
      && (!event.pointerType || event.pointerType === handledTap.pointerType)
      && handledTap.button === event.target.closest('button');
    if (!preventClick && !duplicate) return;
    preventClick = false;
    handledTap = undefined;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  function update(event) {
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (gesture.axis === 'record') {
      composer.previewCancel(dx < -45);
      gesture.cancelRecording = dx < -45;
      return;
    }
    const elapsed = event.timeStamp - gesture.time;
    if (elapsed > 1) {
      const instant = Math.max(-1600, Math.min(1600, (event.clientY - gesture.lastY) * 1000 / elapsed));
      const weight = elapsed > 85 ? 1 : .42;
      gesture.v += (instant - gesture.v) * weight;
    }
    gesture.lastY = event.clientY;
    gesture.time = event.timeStamp;
    if (!gesture.axis && Math.max(Math.abs(dx), Math.abs(dy)) > 7) {
      clearTimeout(gesture.hold);
      gesture.axis = Math.abs(dx) > Math.abs(dy) ? 'horizontal' : 'vertical';
      if (event.type === 'pointermove') gesture.surface.setPointerCapture(gesture.id);
    }
    if (gesture.axis !== 'vertical') return;
    const distance = Math.max(108, (rows - 1) * rowHeight);
    const position = gesture.origin + dy / distance;
    const edge = position < 0 ? position : position > 1 ? position - 1 : 0;
    drive(edge ? (edge > 0 ? 1 : 0) + edge * .31 / (1 + Math.abs(edge) * 2) : position);
  }

  function finish(event, cancelled) {
    if (gesture?.id !== event.pointerId) return;
    if (!cancelled) update(event);
    const moving = gesture;
    gesture = undefined;
    clearTimeout(moving.hold);
    if (moving.axis === 'record') {
      preventClick = true;
      composer.endRecord(cancelled || moving.cancelRecording, event);
      return;
    }
    if (!moving.axis) {
      const button = moving.tapButton;
      if (!cancelled && button && !button.disabled
        && document.elementFromPoint(event.clientX, event.clientY)?.closest('button') === button) {
        handledTap = { button, pointerType: event.pointerType, time: event.timeStamp };
        activate(button, event);
      }
      return;
    }
    preventClick = true;
    if (moving.axis === 'vertical') {
      const distance = Math.max(108, (rows - 1) * rowHeight);
      const projected = moving.origin + (event.clientY - moving.y + moving.v * .22) / distance;
      setExpanded(cancelled ? moving.open : projected > .5, cancelled ? undefined : event);
    } else if (!cancelled && moving.surface.classList.contains('split-upper') && Math.abs(event.clientX - moving.x) > 50) {
      navigate(event.clientX < moving.x ? 1 : -1, event, moving.open);
    }
  }

  window.addEventListener('pointermove', (event) => {
    if (gesture?.id === event.pointerId) update(event);
  });
  window.addEventListener('pointerup', (event) => finish(event, false));
  window.addEventListener('pointercancel', (event) => finish(event, true));
  root.addEventListener('lostpointercapture', (event) => {
    if (gesture?.surface === event.target) finish(event, true);
  });
  window.addEventListener('blur', () => {
    if (gesture) finish({ pointerId: gesture.id }, true);
  });
  window.addEventListener('resize', () => {
    rowHeight = measureRow();
    paint();
  });
}
