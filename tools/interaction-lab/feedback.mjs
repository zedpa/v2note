export const presets = Object.freeze({
  soft: Object.freeze({ time: 410, ink: 220, line: 245, press: .90, overshoot: 1.07, particles: 6, reach: 34, pitch: 235, volume: .047, vibration: 8 }),
  crisp: Object.freeze({ time: 245, ink: 115, line: 145, press: .86, overshoot: 1.035, particles: 4, reach: 29, pitch: 285, volume: .052, vibration: 12 }),
  playful: Object.freeze({ time: 570, ink: 255, line: 315, press: .84, overshoot: 1.22, particles: 9, reach: 51, pitch: 255, volume: .06, vibration: 16 }),
});

const soundTones = Object.freeze({
  wood: { pitch: 1, length: 1, pitchFall: .86, partials: [[1, 1], [2.76, .24], [4.19, .085]] },
  clear: { pitch: 1.42, length: .91, pitchFall: .97, partials: [[1, .87], [2.01, .22], [3.5, .12]] },
  soft: { pitch: .79, length: .84, pitchFall: .82, partials: [[1, 1], [1.96, .12], [3.88, .025]] },
});

export function normalizeSoundOptions({ tone, volume } = {}) {
  const level = typeof volume === 'string' && volume.trim() ? Number(volume) : volume;
  return {
    tone: Object.hasOwn(soundTones, tone) ? tone : 'wood',
    volume: Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : .5,
  };
}

export function getPreset(mode) {
  return Object.hasOwn(presets, mode) ? presets[mode] : presets.soft;
}

export function createFeedback(view = window, adapter = {}) {
  const { document } = view;
  let context;
  let active;

  function stop() {
    if (!active) return;
    const playback = active;
    active = undefined;
    playback.stop();
  }

  function visibilityChanged() {
    if (document.hidden) stop();
  }

  function haptic(event, checked, options, kind) {
    if (!options.haptics || !event?.isTrusted || document.hidden) return;
    try {
      if (adapter.haptic) adapter.haptic({ checked, mode: options.mode, ...(kind && { kind }) });
      else view.navigator.vibrate?.(kind === 'threshold' ? 6 : checked ? getPreset(options.mode).vibration : 5);
    } catch {
      // A host can decline a feedback request.
    }
  }

  function play(event, checked, options) {
    stop();
    if (!event?.isTrusted || document.hidden) return;
    const preset = getPreset(options.mode);
    haptic(event, checked, options);
    const { tone, volume } = normalizeSoundOptions(options);
    if (!options.sound || volume === 0) return;
    if (adapter.sound) {
      try {
        const stopSound = adapter.sound({ checked, mode: options.mode, tone, volume });
        if (typeof stopSound === 'function') active = { stop: stopSound };
      } catch {
        // A host can decline a feedback request.
      }
      return;
    }
    const Audio = view.AudioContext ?? view.webkitAudioContext;
    if (!Audio) return;

    try {
      context ??= new Audio();
      const now = context.currentTime;
      const output = context.createGain();
      output.gain.value = preset.volume * volume * 2;
      output.connect(context.destination);
      active = { output, stop: () => output.disconnect() };
      const shape = soundTones[tone];
      const decay = (options.mode === 'crisp' ? .034 : .055) * shape.length;
      const gap = options.mode === 'playful' ? .036 : .023;
      const note = preset.pitch * shape.pitch * (checked ? 1 : .77);
      for (const [offset, pitch, strength] of [[0, note, 1], [gap, note * (checked ? 1.25 : .81), .61]]) {
        for (const [partial, level] of shape.partials) {
          const start = now + offset;
          const length = decay / Math.sqrt(partial);
          const voice = context.createOscillator();
          const envelope = context.createGain();
          voice.frequency.setValueAtTime(pitch * partial, start);
          voice.frequency.exponentialRampToValueAtTime(pitch * partial * shape.pitchFall, start + length);
          envelope.gain.setValueAtTime(.0001, start);
          envelope.gain.exponentialRampToValueAtTime(strength * level, start + .002);
          envelope.gain.exponentialRampToValueAtTime(.0001, start + length);
          voice.connect(envelope).connect(output);
          voice.start(start);
          voice.stop(start + length + .002);
          if (offset && partial === 1) voice.onended = () => {
            if (active?.output === output) stop();
          };
        }
      }
      if (context.state === 'suspended') context.resume().catch(() => {
        if (active?.output === output) stop();
      });
    } catch {
      stop();
    }
  }

  document.addEventListener('visibilitychange', visibilityChanged);
  return {
    haptic,
    play,
    stop,
    destroy() {
      stop();
      document.removeEventListener('visibilitychange', visibilityChanged);
      context?.close().catch(() => {});
    },
  };
}
