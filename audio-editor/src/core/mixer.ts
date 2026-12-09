/**
 * The mix: builds the Web Audio graph for a timeline and schedules every clip into it. One
 * function serves live playback (an AudioContext) and the finished mix (an OfflineAudioContext), so
 * what you hear is what you export.
 *
 *   clip source → clip gain (volume, fades) → clip pan → track input → effects → track fader →
 *   track pan → master → destination
 */
import { INSTRUMENTS, type InstrumentSpec } from "./instruments";
import { clipNotes } from "./midi";
import { playNote, specFor } from "./synth";
import { audibleTracks, beatMs, clipEnd, effectAmount, fadeFactor, timelineEnd, type Clip, type Timeline, type Track } from "./timeline";

export interface TrackNodes {
  input: GainNode;
  fader: GainNode;
  pan: StereoPannerNode;
}

export interface Scheduled {
  /** The tracks' fader and pan nodes, so level changes can be applied while playing. */
  tracks: Map<string, TrackNodes>;
  master: GainNode;
  /** Stop everything scheduled. */
  stop: () => void;
  /** Where the timeline ends, in milliseconds. */
  endMs: number;
}

export interface ScheduleOptions {
  /** Audio-context time that `fromMs` plays at. Default: the context's current time plus a moment. */
  at?: number;
  buffers: ReadonlyMap<string, AudioBuffer>;
  instruments?: Record<string, InstrumentSpec>;
  /** Clicks on every beat from `fromMs`, straight to the output (never part of a render). */
  metronome?: { destination: AudioNode; volume: number } | null;
  /** Leave muted tracks out entirely (a render). Live, they stay in the graph so mute and solo apply without a gap. */
  skipInaudible?: boolean;
}

const impulses = new WeakMap<BaseAudioContext, AudioBuffer>();
function impulse(ctx: BaseAudioContext): AudioBuffer {
  let buffer = impulses.get(ctx);
  if (!buffer) {
    const length = Math.floor(ctx.sampleRate * 2.2);
    buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    let seed = 987654321;
    for (let c = 0; c < 2; c += 1) {
      const data = buffer.getChannelData(c);
      for (let i = 0; i < length; i += 1) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        data[i] = ((seed / 0xffffffff) * 2 - 1) * (1 - i / length) ** 3;
      }
    }
    impulses.set(ctx, buffer);
  }
  return buffer;
}

/** The effect chain of a track: a node to feed and a node to read from. */
function effectChain(ctx: BaseAudioContext, track: Track, tempo: number): { input: AudioNode; output: AudioNode } {
  const input = ctx.createGain();
  let tail: AudioNode = input;
  const lowCut = effectAmount(track, "low_cut");
  const highCut = effectAmount(track, "high_cut");
  const compressor = effectAmount(track, "compressor");
  const echo = effectAmount(track, "echo");
  const reverb = effectAmount(track, "reverb");
  if (lowCut > 20) { const f = ctx.createBiquadFilter(); f.type = "highpass"; f.frequency.value = lowCut; tail.connect(f); tail = f; }
  if (highCut < 20000) { const f = ctx.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = highCut; tail.connect(f); tail = f; }
  if (compressor > 0) {
    const c = ctx.createDynamicsCompressor();
    c.threshold.value = -6 - compressor * 30;
    c.ratio.value = 2 + compressor * 10;
    c.knee.value = 6;
    c.attack.value = 0.01;
    c.release.value = 0.2;
    const makeup = ctx.createGain();
    makeup.gain.value = 1 + compressor * 0.8;
    tail.connect(c).connect(makeup);
    tail = makeup;
  }
  if (echo > 0) {
    const sum = ctx.createGain();
    const delay = ctx.createDelay(2);
    delay.delayTime.value = Math.min(1.9, (beatMs(tempo) * 0.75) / 1000); // a dotted eighth, in time with the music
    const feedback = ctx.createGain();
    feedback.gain.value = 0.38;
    const wet = ctx.createGain();
    wet.gain.value = echo;
    tail.connect(sum);
    tail.connect(delay);
    delay.connect(feedback).connect(delay);
    delay.connect(wet).connect(sum);
    tail = sum;
  }
  if (reverb > 0) {
    const sum = ctx.createGain();
    const convolver = ctx.createConvolver();
    convolver.buffer = impulse(ctx);
    const wet = ctx.createGain();
    wet.gain.value = reverb * 0.9;
    const dry = ctx.createGain();
    dry.gain.value = 1 - reverb * 0.4;
    tail.connect(dry).connect(sum);
    tail.connect(convolver).connect(wet).connect(sum);
    tail = sum;
  }
  return { input, output: tail };
}

/** A fingerprint of what changes the shape of the graph: anything else can be applied live. */
export function structureKey(timeline: Timeline): string {
  return JSON.stringify([timeline.tempo, timeline.tracks.map((t) => [t.id, t.instrument, t.effects, t.clips])]);
}

function gainEnvelope(param: AudioParam, clip: Clip, level: number, fromMs: number, startAt: number, atOf: (ms: number) => number) {
  const from = Math.max(clip.start_ms, fromMs);
  param.setValueAtTime(fadeFactor(clip, from) * level, startAt);
  const points = new Set<number>();
  if (clip.fade_in_ms > 0) points.add(clip.start_ms + clip.fade_in_ms);
  if (clip.fade_out_ms > 0) points.add(clipEnd(clip) - clip.fade_out_ms);
  points.add(clipEnd(clip));
  for (const p of [...points].sort((a, b) => a - b)) {
    if (p <= from) continue;
    param.linearRampToValueAtTime(fadeFactor(clip, p === clipEnd(clip) ? p - 0.001 : p) * level, atOf(p));
  }
}

/** Schedule the whole timeline from `fromMs` into `destination`. */
export function scheduleTimeline(ctx: BaseAudioContext, destination: AudioNode, timeline: Timeline, fromMs: number, options: ScheduleOptions): Scheduled {
  const instruments = options.instruments ?? INSTRUMENTS;
  const base = options.at ?? ctx.currentTime + 0.06;
  const atOf = (ms: number) => base + (ms - fromMs) / 1000;
  const stoppers: (() => void)[] = [];
  const master = ctx.createGain();
  master.gain.value = timeline.master_volume;
  master.connect(destination);
  const tracks = new Map<string, TrackNodes>();
  const heard = new Set(audibleTracks(timeline).map((t) => t.id));

  for (const track of timeline.tracks) {
    const chain = effectChain(ctx, track, timeline.tempo);
    const fader = ctx.createGain();
    fader.gain.value = heard.has(track.id) ? track.volume : 0;
    const pan = ctx.createStereoPanner();
    pan.pan.value = track.pan;
    chain.output.connect(fader).connect(pan).connect(master);
    tracks.set(track.id, { input: chain.input as GainNode, fader, pan });
    if (options.skipInaudible && !heard.has(track.id)) continue;

    for (const clip of track.clips) {
      if (clipEnd(clip) <= fromMs) continue;
      const playFrom = Math.max(clip.start_ms, fromMs);
      if (track.kind === "midi") {
        const spec = specFor(track.instrument, instruments);
        const level = ctx.createGain();
        level.gain.value = 1;
        gainEnvelope(level.gain, clip, clip.volume ?? 1, fromMs, atOf(playFrom), atOf);
        const clipPan = ctx.createStereoPanner();
        clipPan.pan.value = clip.pan ?? 0;
        level.connect(clipPan).connect(chain.input);
        for (const n of clipNotes(clip)) {
          const start = clip.start_ms + n.start_ms;
          const end = start + n.duration_ms;
          if (end <= playFrom) continue;
          const from = Math.max(start, playFrom);
          playNote(ctx, level, spec, n.pitch, n.velocity, atOf(from), (end - from) / 1000);
        }
        continue;
      }
      const buffer = clip.asset_id ? options.buffers.get(clip.asset_id) : undefined;
      if (!buffer) continue;
      const speed = clip.speed ?? 1;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = speed;
      const level = ctx.createGain();
      gainEnvelope(level.gain, clip, clip.volume ?? 1, fromMs, atOf(playFrom), atOf);
      const clipPan = ctx.createStereoPanner();
      clipPan.pan.value = clip.pan ?? 0;
      source.connect(level).connect(clipPan).connect(chain.input);
      const offset = ((clip.in_ms ?? 0) + (playFrom - clip.start_ms) * speed) / 1000;
      const seconds = ((clipEnd(clip) - playFrom) * speed) / 1000;
      if (offset < buffer.duration) {
        source.start(atOf(playFrom), offset, Math.min(seconds, buffer.duration - offset));
        stoppers.push(() => { try { source.stop(); } catch { /* not started */ } });
      }
    }
  }

  if (options.metronome) {
    const { destination: out, volume } = options.metronome;
    const step = beatMs(timeline.tempo);
    const end = Math.max(timelineEnd(timeline), fromMs) + 30 * 60_000;
    for (let beat = Math.ceil(fromMs / step - 1e-6); beat * step < end; beat += 1) {
      const when = atOf(beat * step);
      const accent = beat % timeline.beats_per_bar === 0;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.frequency.value = accent ? 1760 : 1175;
      g.gain.setValueAtTime(volume * (accent ? 0.9 : 0.55), when);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.06);
      osc.connect(g).connect(out);
      osc.start(when);
      osc.stop(when + 0.08);
      stoppers.push(() => { try { osc.stop(); } catch { /* not started */ } });
      if (beat > 4000) break;
    }
  }

  return {
    tracks,
    master,
    endMs: timelineEnd(timeline),
    stop: () => {
      for (const s of stoppers) s();
      master.disconnect();
    },
  };
}
