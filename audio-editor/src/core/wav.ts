/**
 * Sound as numbers, with no browser needed (tests/wav.test.ts): a WAV encoder for the finished mix
 * and the peaks the timeline draws waveforms from.
 */

export type BitDepth = 16 | 24 | 32;

/**
 * Encode channels of samples (-1 to 1) as a WAV file. 16 and 24 bit are integer PCM (clipped to
 * the range); 32 bit is floating point.
 */
export function encodeWav(channels: readonly Float32Array[], sampleRate: number, bitDepth: BitDepth = 16): Uint8Array {
  const count = Math.max(1, channels.length);
  const frames = channels[0]?.length ?? 0;
  const bytes = bitDepth / 8;
  const dataSize = frames * count * bytes;
  const out = new Uint8Array(44 + dataSize);
  const view = new DataView(out.buffer);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i += 1) out[at + i] = s.charCodeAt(i); };
  text(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true);
  view.setUint16(22, count, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * count * bytes, true);
  view.setUint16(32, count * bytes, true);
  view.setUint16(34, bitDepth, true);
  text(36, "data");
  view.setUint32(40, dataSize, true);
  let at = 44;
  for (let i = 0; i < frames; i += 1) {
    for (let c = 0; c < count; c += 1) {
      const v = Math.max(-1, Math.min(1, channels[c]?.[i] ?? 0));
      if (bitDepth === 16) view.setInt16(at, Math.round(v < 0 ? v * 32768 : v * 32767), true);
      else if (bitDepth === 24) {
        const n = Math.round(v < 0 ? v * 8388608 : v * 8388607);
        out[at] = n & 255; out[at + 1] = (n >> 8) & 255; out[at + 2] = (n >> 16) & 255;
      } else view.setFloat32(at, v, true);
      at += bytes;
    }
  }
  return out;
}

export interface Peaks {
  /** Buckets per second of sound. */
  perSecond: number;
  /** The loudest absolute sample in each bucket, 0 to 1 (all channels together). */
  data: Float32Array;
}

/** The loudest sample in each slice of the sound, for drawing a waveform without keeping the samples. */
export function computePeaks(channels: readonly Float32Array[], sampleRate: number, perSecond = 100): Peaks {
  const frames = channels[0]?.length ?? 0;
  const size = Math.max(1, Math.floor(sampleRate / perSecond));
  const data = new Float32Array(Math.ceil(frames / size));
  for (const ch of channels) {
    for (let b = 0; b < data.length; b += 1) {
      const from = b * size;
      const to = Math.min(frames, from + size);
      let max = data[b]!;
      for (let i = from; i < to; i += 1) {
        const v = Math.abs(ch[i] ?? 0);
        if (v > max) max = v;
      }
      data[b] = max;
    }
  }
  return { perSecond, data };
}

/**
 * Peaks for the stretch [fromMs, toMs) of a sound, as `count` values, for a waveform of that width.
 * Each value is the loudest bucket it covers.
 */
export function peaksWindow(peaks: Peaks, fromMs: number, toMs: number, count: number): Float32Array {
  const out = new Float32Array(Math.max(0, count));
  if (!out.length || toMs <= fromMs) return out;
  const per = peaks.perSecond / 1000;
  const span = (toMs - fromMs) / out.length;
  for (let i = 0; i < out.length; i += 1) {
    const a = Math.floor((fromMs + i * span) * per);
    const b = Math.max(a + 1, Math.ceil((fromMs + (i + 1) * span) * per));
    let max = 0;
    for (let k = Math.max(0, a); k < Math.min(peaks.data.length, b); k += 1) if (peaks.data[k]! > max) max = peaks.data[k]!;
    out[i] = max;
  }
  return out;
}

/** The loudest sample of a mix: 1 is full scale, above 1 would clip. */
export function peakLevel(channels: readonly Float32Array[]): number {
  let max = 0;
  for (const ch of channels) for (let i = 0; i < ch.length; i += 1) { const v = Math.abs(ch[i]!); if (v > max) max = v; }
  return max;
}
