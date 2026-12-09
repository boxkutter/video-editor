import { describe, expect, it } from "vitest";
import { computePeaks, encodeWav, peakLevel, peaksWindow } from "../src/core/wav";

const text = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

describe("WAV encoding", () => {
  const left = Float32Array.from([0, 0.5, -0.5, 1, -1]);
  const right = Float32Array.from([0, -0.5, 0.5, 2, -2]); // out of range is clipped, not wrapped

  it("writes a valid 16-bit stereo header", () => {
    const wav = encodeWav([left, right], 44100, 16);
    const v = new DataView(wav.buffer);
    expect([text(wav, 0, 4), text(wav, 8, 4), text(wav, 12, 4), text(wav, 36, 4)]).toEqual(["RIFF", "WAVE", "fmt ", "data"]);
    expect(v.getUint32(4, true)).toBe(wav.length - 8);
    expect([v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint32(28, true), v.getUint16(32, true), v.getUint16(34, true)]).toEqual([1, 2, 44100, 176400, 4, 16]);
    expect(v.getUint32(40, true)).toBe(5 * 2 * 2);
    expect(wav.length).toBe(44 + 20);
  });

  it("interleaves the channels and scales to 16 bits", () => {
    const v = new DataView(encodeWav([left, right], 8000, 16).buffer);
    const sample = (i: number) => v.getInt16(44 + i * 2, true);
    expect([sample(0), sample(1)]).toEqual([0, 0]);
    expect([sample(2), sample(3)]).toEqual([16384, -16384]); // 0.5 and -0.5, interleaved left then right
    expect([sample(6), sample(7)]).toEqual([32767, 32767]); // clipped
    expect([sample(8), sample(9)]).toEqual([-32768, -32768]);
  });

  it("writes 24-bit and float files", () => {
    const w24 = encodeWav([Float32Array.from([0.5, -1])], 48000, 24);
    expect(w24.length).toBe(44 + 6);
    expect([w24[44], w24[45], w24[46]]).toEqual([0x00, 0x00, 0x40]); // 0.5 * 8388607 rounds to 0x400000
    expect([w24[47], w24[48], w24[49]]).toEqual([0x00, 0x00, 0x80]); // -1 is the most negative
    const w32 = encodeWav([Float32Array.from([0.25])], 48000, 32);
    const v = new DataView(w32.buffer);
    expect(v.getUint16(20, true)).toBe(3); // IEEE float
    expect(v.getFloat32(44, true)).toBe(0.25);
  });

  it("makes a valid empty file", () => {
    const wav = encodeWav([new Float32Array(0)], 44100);
    expect(wav.length).toBe(44);
    expect(new DataView(wav.buffer).getUint32(40, true)).toBe(0);
  });
});

describe("peaks", () => {
  it("keeps the loudest sample of every slice, across channels", () => {
    const a = new Float32Array(1000); a[10] = 0.5; a[450] = -0.25;
    const b = new Float32Array(1000); b[20] = -0.75;
    const peaks = computePeaks([a, b], 1000, 10); // 100 samples a bucket
    expect(peaks.data).toHaveLength(10);
    expect(peaks.data[0]).toBe(0.75);
    expect(peaks.data[4]).toBe(0.25);
    expect(peaks.data[9]).toBe(0);
  });

  it("cuts a window out for drawing", () => {
    const a = new Float32Array(1000);
    for (let i = 0; i < 1000; i += 1) a[i] = i < 500 ? 0.2 : 0.9;
    const peaks = computePeaks([a], 1000, 100);
    const w = peaksWindow(peaks, 0, 1000, 4);
    expect(Array.from(w).map((x) => Math.round(x * 10) / 10)).toEqual([0.2, 0.2, 0.9, 0.9]);
    expect(peaksWindow(peaks, 0, 1000, 0)).toHaveLength(0);
    expect(peaksWindow(peaks, 500, 500, 4).every((x) => x === 0)).toBe(true);
    expect(peaksWindow(peaks, 5000, 6000, 3).every((x) => x === 0)).toBe(true); // past the end
  });

  it("reads the level of a mix", () => {
    expect(peakLevel([Float32Array.from([0.1, -0.8]), Float32Array.from([0.3])])).toBeCloseTo(0.8);
    expect(peakLevel([])).toBe(0);
  });
});
