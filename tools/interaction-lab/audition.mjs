import { createFeedback } from './feedback.mjs';

export function createAudition(view = window) {
  const feedback = createFeedback(view);
  return {
    play(event, options) {
      if (options.volume <= 0) {
        feedback.stop();
        return;
      }
      feedback.play(event, true, { ...options, sound: true, haptics: false });
    },
    stop: feedback.stop,
    destroy: feedback.destroy,
  };
}

export function listenForAudition(view, getOptions, signal) {
  const audition = createAudition(view);
  const excluded = [
    'a, input, textarea, select, label, [contenteditable], form',
    '[data-guide="fab"], [data-testid*="record"], [aria-label*="录音"]',
    '[role="textbox"], [role="combobox"], [type="submit"]',
  ].join(', ');
  view.document.addEventListener('click', (event) => {
    const options = getOptions();
    if (!event.isTrusted || event.defaultPrevented || !options.clickAudition || !options.sound) return;
    const control = event.target.closest?.('button, [role="button"], [role="tab"], [role="switch"], [role="menuitem"], summary');
    if (!control || control.disabled || control.getAttribute('aria-disabled') === 'true' || event.target.closest?.(excluded)) return;
    const label = control.getAttribute('aria-label') || control.textContent.trim();
    if (/录音|麦克风|登录|注册|发送验证码/.test(label)) return;
    audition.play(event, options);
  }, { signal, capture: true });
  signal.addEventListener('abort', () => audition.destroy(), { once: true });
  return audition;
}
