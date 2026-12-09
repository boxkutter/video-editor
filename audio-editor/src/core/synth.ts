/**
 * Plays notes on the built-in instruments with the Web Audio API. Works on any audio context, so
 * the same code plays live and renders the finished mix offline.
 */
import { DRUM_NAMES, INSTRUMENTS, type InstrumentSpec } from "./instruments";
import { midiToFrequency, velocityGain } from "./midi";

const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();
function noise(ctx: BaseAudioContext): AudioBuffer {
  let buffer = noiseCache.get(ctx);
  if (!buffer) {
    buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 1.5), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let seed = 12345; // the same noise every time, so renders are repeatable
    for (let i = 0; i < data.length; i += 1) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }
    noiseCache.set(ctx, buffer);
  }
  return buffer;
}

export interface Voice {
  /** End the note at this audio-context time (the release then plays out). */
  release: (at: number) => void;
}

function drum(ctx: BaseAudioContext, out: AudioNode, pitch: number, level: number, when: number): Voice {
  const name = DRUM_NAMES[pitch] ?? "Snare";
  const env = ctx.createGain();
  env.connect(out);
  const burst = (type: BiquadFilterType, freq: number, length: number, peak: number) => {
    const src = ctx.createBufferSource();
    src.buffer = noise(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(peak * level, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + length);
    src.connect(filter).connect(g).connect(env);
    src.start(when);
    src.stop(when + length + 0.05);
  };
  const tone = (from: number, to: number, length: number, peak: number) => {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(from, when);
    osc.frequency.exponentialRampToValueAtTime(to, when + length * 0.8);
    const g = ctx.createGain();
    g.gain.setValueAtTime(peak * level, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + length);
    osc.connect(g).connect(env);
    osc.start(when);
    osc.stop(when + length + 0.05);
  };
  if (name === "Kick") tone(150, 45, 0.35, 1);
  else if (name === "Snare") { tone(220, 120, 0.12, 0.5); burst("highpass", 1500, 0.2, 0.7); }
  else if (name === "Side stick") tone(800, 400, 0.04, 0.6);
  else if (name === "Clap") { burst("bandpass", 1500, 0.05, 0.8); burst("bandpass", 1500, 0.18, 0.7); }
  else if (name.includes("tom")) tone(name === "Low tom" ? 110 : name === "Mid tom" ? 160 : 220, 70, 0.3, 0.9);
  else if (name === "Closed hat" || name === "Pedal hat") burst("highpass", 7500, 0.06, 0.45);
  else if (name === "Open hat") burst("highpass", 7000, 0.35, 0.4);
  else if (name === "Crash" || name === "Ride" || name === "Ride bell") burst("highpass", 5500, name === "Crash" ? 1.1 : 0.6, 0.4);
  else tone(560, 540, 0.25, 0.5); // cowbell and anything else
  return { release: () => {} }; // a drum hit plays out by itself
}

/**
 * Start a note on an instrument at audio time `when`, returning a voice to release later. For a
 * note whose length is known, use `playNote`.
 */
export function startNote(ctx: BaseAudioContext, out: AudioNode, spec: InstrumentSpec, pitch: number, velocity: number, when: number): Voice {
  const level = velocityGain(velocity) * spec.gain;
  if (spec.kind === "drums") return drum(ctx, out, pitch, level, when);
  const freq = midiToFrequency(pitch);
  const env = ctx.createGain();
  let tail: AudioNode = env;
  if (spec.cutoff) {
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = Math.min(spec.cutoff * (0.6 + velocity / 127), 18000);
    env.connect(filter);
    tail = filter;
  }
  tail.connect(out);
  const oscillators: OscillatorNode[] = [];
  const add = (multiplier: number, detune: number, mix: number) => {
    const osc = ctx.createOscillator();
    osc.type = spec.wave;
    osc.frequency.value = freq * multiplier;
    osc.detune.value = detune;
    const g = ctx.createGain();
    g.gain.value = mix;
    osc.connect(g).connect(env);
    osc.start(when);
    oscillators.push(osc);
  };
  if (spec.detune) { add(1, -spec.detune, 0.5); add(1, spec.detune, 0.5); }
  else add(1, 0, 1);
  if (spec.octave) add(2, 0, spec.octave);
  // attack to the peak, then fall to the sustain level
  const attack = Math.max(0.001, spec.attack);
  env.gain.setValueAtTime(0, when);
  env.gain.linearRampToValueAtTime(level, when + attack);
  env.gain.setTargetAtTime(level * spec.sustain, when + attack, Math.max(0.005, spec.decay / 3));
  let released = false;
  return {
    release: (at) => {
      if (released) return;
      released = true;
      const end = Math.max(at, when + attack);
      env.gain.cancelScheduledValues(end);
      // hold where the envelope is; the exponential approach is read back from its formula
      const t = end - (when + attack);
      const decayed = level * spec.sustain + (level - level * spec.sustain) * Math.exp(-t / Math.max(0.005, spec.decay / 3));
      env.gain.setValueAtTime(end > when + attack ? decayed : level * (end - when) / attack, end);
      env.gain.setTargetAtTime(0, end, Math.max(0.005, spec.release / 3));
      for (const o of oscillators) o.stop(end + spec.release * 1.5 + 0.05);
    },
  };
}

/** Play a note of known length: starts at `when`, released after `seconds`. */
export function playNote(ctx: BaseAudioContext, out: AudioNode, spec: InstrumentSpec, pitch: number, velocity: number, when: number, seconds: number): void {
  const voice = startNote(ctx, out, spec, pitch, velocity, when);
  if (spec.kind !== "drums") voice.release(when + Math.max(0.01, seconds));
}

export function specFor(instrument: string | undefined, instruments: Record<string, InstrumentSpec> = INSTRUMENTS): InstrumentSpec {
  return instruments[instrument ?? ""] ?? instruments.piano ?? INSTRUMENTS.piano!;
}
