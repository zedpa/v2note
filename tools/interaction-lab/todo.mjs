import { createFeedback, getPreset } from './feedback.mjs';

const LEFT_THRESHOLD = 60;
const RIGHT_THRESHOLD = 80;
const ACTION_WIDTH = 120;
const COPY_SHIFT = 63;
const settleMotion = {
  crisp: [170, 'cubic-bezier(.22,.8,.32,1)'],
  soft: [275, 'cubic-bezier(.17,.76,.32,1.05)'],
  playful: [405, 'cubic-bezier(.16,.8,.3,1.25)'],
};

const template = `
  <style>
    :host { display:block; width:100%; max-width:432px; }
    .swipe { position:relative; overflow:hidden; border-radius:18px; background:#fff; box-shadow:0 3px 8px #57351f0b; }
    .card { position:relative; box-sizing:border-box; display:flex; align-items:stretch; gap:8px; width:100%; min-height:88px;
      padding-left:10px; border:1px solid #e9dfd3; border-radius:18px; background:#fff; color:#412b22;
      touch-action:pan-y; }
    button { font:inherit; color:inherit; border:0; padding:0; background:transparent; cursor:pointer;
      -webkit-tap-highlight-color:transparent; }
    button:focus-visible { outline:2px solid #9d6446; outline-offset:-3px; }
    .toggle { position:relative; display:grid; place-items:center; flex:0 0 54px; width:54px; height:54px;
      align-self:center; border-radius:14px; touch-action:pan-y; }
    .completion, .actions { position:absolute; top:0; bottom:0; display:flex; align-items:center; color:#fff; }
    .completion { inset-inline:0; gap:6px; padding-inline:14px; background:#19804f; }
    .actions { right:0; width:120px; align-items:stretch; }
    .completion[hidden], .actions[hidden] { display:none; }
    .actions button { flex:1; display:grid; place-content:center; justify-items:center; gap:5px; font-size:13px; }
    .actions button:focus-visible { outline-color:#fff; }
    .actions [data-action=postpone] { background:#a96309; }
    .actions [data-action=delete] { background:#b63f3a; }
    .completion svg, .actions svg { width:19px; height:19px; flex:none; fill:none; stroke:currentColor;
      stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }
    .mark { position:relative; display:grid; place-items:center; box-sizing:border-box; width:30px;
      height:30px; border:1.5px solid #bf967d; border-radius:50%; background:#fffdf9; pointer-events:none; }
    .ink, .particles { position:absolute; inset:0; display:grid; place-items:center; pointer-events:none; }
    .ink { inset:-1.5px; border-radius:50%; background:#934b33; transform:scale(0); opacity:0; }
    [aria-checked=true] .ink { transform:scale(1); opacity:1; }
    .mark svg { position:relative; overflow:visible; width:19px; height:19px; opacity:0; }
    .mark path { fill:none; stroke:#fffaf6; stroke-width:2.3; stroke-linecap:round; stroke-linejoin:round;
      stroke-dasharray:20; stroke-dashoffset:20; }
    [aria-checked=true] svg { opacity:1; }
    [aria-checked=true] path { stroke-dashoffset:0; }
    .copy { flex:1; display:grid; grid-template-columns:minmax(0,1fr); align-content:center; justify-items:start; gap:6px; min-width:0;
      padding:10px 14px 10px 0; line-height:1.3; text-align:left; user-select:none; touch-action:pan-y; border-radius:12px; }
    .title { position:relative; color:#412b22; width:max-content; max-width:100%; font-size:17px; font-weight:550; white-space:nowrap; }
    .label { display:block; overflow:hidden; text-overflow:ellipsis; }
    .card[data-checked] .title { color:#846c60; }
    .strike { position:absolute; inset:54% 0 auto; height:1px; border-radius:1px; background:#a66a50;
      transform:scaleX(0); transform-origin:left; }
    .card[data-checked] .strike { transform:scaleX(1); }
    .caption { font-size:13px; color:#826b5e; }
    .particles i { position:absolute; left:50%; top:50%; width:4px; height:4px; border-radius:50%; }
    .particles .ripple { box-sizing:border-box; inset:50% auto auto 50%; width:34px; height:34px;
      margin:-17px; border:1px solid #b06b4a; background:transparent; }
  </style>
  <div class="swipe">
    <div class="completion" aria-hidden="true" hidden>
      <svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></svg>完成
    </div>
    <div class="actions" inert hidden>
      <button type="button" data-action="postpone"><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>推迟</button>
      <button type="button" data-action="delete"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h16m-14 0 1 13h10l1-13M9 7V4h6v3m-5 4v5m4-5v5"/></svg>删除</button>
    </div>
    <div class="card">
    <button class="toggle" type="button" role="checkbox" aria-checked="false" aria-labelledby="todo-title" aria-describedby="todo-caption">
      <span class="particles" aria-hidden="true"></span>
      <span class="mark" aria-hidden="true">
        <span class="ink"></span>
        <svg viewBox="0 0 20 20"><path d="M4.5 10.2l3.4 3.4 7.6-7.5"/></svg>
      </span>
    </button>
    <button class="copy" type="button" aria-labelledby="todo-title" aria-describedby="todo-caption">
      <span class="title" id="todo-title"><span class="label"></span><span class="strike" aria-hidden="true"></span></span>
      <span class="caption" id="todo-caption"></span>
    </button>
    </div>
  </div>
`;

export function mountTodo(container, {
  title = '去图书馆还书', caption = '今天 · 30 分钟', getOptions, adapter, onChange, onAction, onOpen, onPress,
} = {}) {
  const doc = container.ownerDocument;
  const view = doc.defaultView;
  const host = doc.createElement('div');
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = template;
  container.append(host);

  shadow.querySelector('.label').textContent = title;
  shadow.querySelector('.caption').textContent = caption;
  const button = shadow.querySelector('.toggle');
  const card = shadow.querySelector('.card');
  const copy = shadow.querySelector('.copy');
  const completion = shadow.querySelector('.completion');
  const actions = shadow.querySelector('.actions');
  const mark = shadow.querySelector('.mark');
  const ink = shadow.querySelector('.ink');
  const icon = mark.querySelector('svg');
  const line = icon.querySelector('path');
  const strike = shadow.querySelector('.strike');
  const particles = shadow.querySelector('.particles');
  const feedback = createFeedback(view, adapter);
  const animations = new Map();
  const motionQuery = view.matchMedia('(prefers-reduced-motion: reduce)');
  let pointer = null;
  let checked = false;
  let gesture = null;
  let open = false;
  let offset = 0;
  let settle = null;
  let copySettle = null;

  function settings() {
    return getOptions?.() ?? { mode: 'soft', sound: false, haptics: false, reduced: motionQuery.matches };
  }

  function animate(element, frames, duration, easing = 'cubic-bezier(.2,.72,.24,1)') {
    animations.get(element)?.cancel();
    const animation = element.animate(frames, { duration, easing });
    animations.set(element, animation);
    animation.onfinish = () => {
      if (animations.get(element) === animation) animations.delete(element);
      if (element.parentNode === particles) element.remove();
    };
  }

  function clear() {
    for (const animation of animations.values()) animation.cancel();
    animations.clear();
    particles.replaceChildren();
  }

  function copyShift(position) {
    return Math.max(0, -position * COPY_SHIFT / ACTION_WIDTH);
  }

  function paint(position, preview = position, shift = copyShift(position)) {
    offset = position;
    card.style.transform = `translateX(${position}px)`;
    copy.style.marginInlineStart = `${shift}px`;
    completion.hidden = preview <= 0;
    actions.hidden = preview >= 0;
  }

  function stopSettling() {
    if (!settle) return offset;
    const position = new view.DOMMatrixReadOnly(view.getComputedStyle(card).transform).m41;
    const shift = Number.parseFloat(view.getComputedStyle(copy).marginInlineStart);
    settle.cancel();
    copySettle?.cancel();
    settle = null;
    copySettle = null;
    paint(position, position, shift);
    return position;
  }

  function setOpen(next, immediate = false) {
    const from = stopSettling();
    const fromShift = copy.style.marginInlineStart || '0px';
    const to = next ? -ACTION_WIDTH : 0;
    const options = settings();
    open = next;
    if (!next && actions.contains(shadow.activeElement)) copy.focus({ preventScroll: true });
    actions.inert = !next;
    if (immediate || options.reduced || Math.abs(from - to) < .5) {
      paint(to);
      return;
    }
    paint(to, to || from);
    const [duration, easing] = settleMotion[options.mode] ?? settleMotion.soft;
    const animation = card.animate(
      [{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }],
      { duration, easing },
    );
    settle = animation;
    if (fromShift !== copy.style.marginInlineStart) {
      copySettle = copy.animate(
        [{ marginInlineStart: fromShift }, { marginInlineStart: copy.style.marginInlineStart }],
        { duration, easing },
      );
    }
    animation.onfinish = () => {
      if (settle !== animation) return;
      settle = null;
      copySettle = null;
      paint(to);
    };
  }

  function releaseCapture(element, id) {
    if (id !== null && element.hasPointerCapture(id)) element.releasePointerCapture(id);
  }

  function cancelGesture() {
    const previous = gesture;
    gesture = null;
    if (previous) releaseCapture(card, previous.id);
  }

  function close(immediate = false) {
    cancelGesture();
    setOpen(false, immediate);
  }

  function restore(value) {
    const id = pointer;
    pointer = null;
    releaseCapture(button, id);
    close(true);
    clear();
    feedback.stop();
    checked = Boolean(value);
    drawState();
  }

  function burst(preset) {
    const ripple = doc.createElement('i');
    ripple.className = 'ripple';
    particles.append(ripple);
    animate(ripple, [
      { transform: 'scale(.76)', opacity: .30 },
      { transform: `scale(${1.5 + preset.reach / 72})`, opacity: 0 },
    ], preset.time);
    for (let index = 0; index < preset.particles; index++) {
      const dot = doc.createElement('i');
      const angle = index * 2 * Math.PI / preset.particles + .28;
      const distance = preset.reach * (.74 + (index % 3) * .13);
      const x = Math.cos(angle) * distance;
      const y = Math.sin(angle) * distance;
      dot.style.background = ['#c68f49', '#bc7152', '#d8a86b'][index % 3];
      particles.append(dot);
      animate(dot, [
        { transform: `translate(${x * .24}px,${y * .24}px) scale(.58)`, opacity: 0 },
        { transform: `translate(${x * .67}px,${y * .67 - 5}px) scale(${index % 2 ? .7 : 1})`, opacity: .82, offset: .34 },
        { transform: `translate(${x}px,${y + 10}px) scale(.36)`, opacity: 0 },
      ], preset.time + (index % 3) * 17, 'linear');
    }
  }

  function drawState() {
    button.setAttribute('aria-checked', String(checked));
    card.toggleAttribute('data-checked', checked);
  }

  function commit(event) {
    const options = settings();
    const preset = getPreset(options.mode);
    const previous = [
      [mark, 'transform'], [ink, 'transform', 'opacity'], [icon, 'opacity'],
      [line, 'strokeDashoffset'], [strike, 'transform'],
    ].map(([element, ...properties]) => [
      element, Object.fromEntries(properties.map((name) => [name, view.getComputedStyle(element)[name]])),
    ]);
    clear();
    checked = !checked;
    drawState();
    if (!options.reduced) {
      const [[, fromMark], [, fromInk], [, fromIcon], [, fromLine], [, fromStrike]] = previous;
      animate(mark, [fromMark, { transform: `scale(${checked ? preset.overshoot : .96})`, offset: .46 },
        { transform: 'scale(1)' }], preset.time * .67);
      animate(ink, [fromInk, { transform: checked ? 'scale(1)' : 'scale(0)', opacity: +checked }], preset.ink);
      animate(icon, [fromIcon, { opacity: +checked }], preset.line, 'linear');
      animate(line, [fromLine, { strokeDashoffset: checked ? 0 : 20 }], preset.line);
      animate(strike, [fromStrike, { transform: `scaleX(${+checked})` }], preset.line);
      if (checked) burst(preset);
    }
    feedback.play(event, checked, options);
    onChange?.(checked);
  }

  function release(event, complete) {
    if (pointer !== event.pointerId) return;
    pointer = null;
    const { left, right, top, bottom } = button.getBoundingClientRect();
    if (complete && event.clientX >= left && event.clientX <= right
      && event.clientY >= top && event.clientY <= bottom) {
      commit(event);
    } else if (settings().reduced) {
      clear();
    } else {
      animate(mark, [{ transform: view.getComputedStyle(mark).transform }, { transform: 'scale(1)' }], 130);
    }
  }

  button.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || pointer !== null) return;
    pointer = event.pointerId;
    button.setPointerCapture(pointer);
    const options = settings();
    if (options.reduced) {
      clear();
      return;
    }
    const transform = view.getComputedStyle(mark).transform;
    animations.get(mark)?.cancel();
    animations.set(mark, mark.animate([{ transform }, { transform: `scale(${getPreset(options.mode).press})` }], {
      duration: options.mode === 'crisp' ? 55 : 80,
      easing: 'ease-out',
      fill: 'forwards',
    }));
  });
  button.addEventListener('pointerup', (event) => release(event, true));
  button.addEventListener('pointercancel', (event) => release(event, false));
  button.addEventListener('lostpointercapture', (event) => release(event, false));
  button.addEventListener('click', (event) => {
    if (event.detail === 0) commit(event);
  });

  card.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || pointer !== null || gesture || button.contains(event.target)) return;
    gesture = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      direction: null,
      base: open ? -ACTION_WIDTH : 0,
      distance: 0,
      pulsed: false,
      fromCopy: copy.contains(event.target),
    };
    card.setPointerCapture(gesture.id);
  });

  function updateGesture(event) {
    const current = gesture;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.direction && Math.max(Math.abs(dx), Math.abs(dy)) > 8) {
      current.direction = Math.abs(dx) > Math.abs(dy) ? 'horizontal' : 'vertical';
      if (current.direction === 'horizontal') {
        current.visualBase = stopSettling();
        actions.inert = true;
        onOpen?.();
      }
    }
    if (current.direction !== 'horizontal' || gesture !== current) return;
    current.distance = Math.min(checked ? 0 : Infinity, current.base + dx);
    const next = Math.max(-ACTION_WIDTH * 1.2, Math.min(checked ? 0 : RIGHT_THRESHOLD * 1.5, current.visualBase + dx));
    paint(next);
    if (!current.pulsed && (current.distance > RIGHT_THRESHOLD || (!open && current.distance < -LEFT_THRESHOLD))) {
      current.pulsed = true;
      feedback.haptic(event, current.distance > RIGHT_THRESHOLD, settings(), 'threshold');
    }
  }

  card.addEventListener('pointermove', (event) => {
    if (gesture?.id === event.pointerId) updateGesture(event);
  });

  function endGesture(event, released) {
    if (gesture?.id !== event.pointerId) return;
    if (released) updateGesture(event);
    const current = gesture;
    gesture = null;
    if (!current) return;
    if (current.direction === 'horizontal') {
      const complete = released && !checked && current.distance > RIGHT_THRESHOLD;
      setOpen(released ? current.distance < -LEFT_THRESHOLD : open);
      if (complete) commit(event);
    } else if (released && !current.direction && current.fromCopy) {
      const { left, right, top, bottom } = copy.getBoundingClientRect();
      if (event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom) onPress?.();
    }
  }

  card.addEventListener('pointerup', (event) => endGesture(event, true));
  card.addEventListener('pointercancel', (event) => endGesture(event, false));
  card.addEventListener('lostpointercapture', (event) => endGesture(event, false));
  copy.addEventListener('click', (event) => {
    if (event.detail === 0) onPress?.();
  });
  for (const action of actions.querySelectorAll('button')) {
    action.addEventListener('click', (event) => {
      if (!open || actions.inert) return;
      close();
      feedback.play(event, false, settings());
      onAction?.(action.dataset.action);
    });
  }

  function syncOptions() {
    const options = settings();
    if (!options.sound) feedback.stop();
    if (options.reduced) {
      clear();
      if (settle) setOpen(open, true);
    }
  }
  motionQuery.addEventListener('change', syncOptions);

  return {
    syncOptions,
    close: () => close(),
    restore,
    reset() {
      restore(false);
    },
    destroy() {
      restore(false);
      feedback.destroy();
      motionQuery.removeEventListener('change', syncOptions);
      host.remove();
    },
  };
}
