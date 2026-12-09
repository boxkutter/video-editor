/**
 * The built-in instruments: small synthesisers (an oscillator, an envelope and an optional filter)
 * that play MIDI tracks in the browser with no sample files to download. A host can add its own
 * through `options.instruments` (same shape), and use `INSTRUMENTS` as the base.
 *
 * `program` is the General MIDI program number the instrument stands for, used when a project is
 * exported as a .mid file and when one is imported.
 */

export interface InstrumentSpec {
  label: string;
  /** "drums" plays the built-in kit (see `DRUM_NAMES`); every other instrument is a pitched voice. */
  kind?: "pitched" | "drums";
  wave: "sine" | "square" | "sawtooth" | "triangle";
  /** Envelope times in seconds; `sustain` is a fraction of the peak. */
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  /** A low-pass filter (Hz) that darkens the voice; omit for none. */
  cutoff?: number;
  /** A second oscillator an octave up, mixed in at this level (0 to 1): organs and bright pianos. */
  octave?: number;
  /** Slight detune between two oscillators, in cents: pads and basses sound wider. */
  detune?: number;
  /** Loudness of the voice, 0 to 1. */
  gain: number;
  /** General MIDI program number (0 to 127). */
  program: number;
}

export const INSTRUMENTS: Record<string, InstrumentSpec> = {
  piano: { label: "Piano", wave: "triangle", attack: 0.004, decay: 1.2, sustain: 0.15, release: 0.35, cutoff: 5200, octave: 0.25, gain: 0.5, program: 0 },
  epiano: { label: "Electric piano", wave: "sine", attack: 0.004, decay: 0.9, sustain: 0.3, release: 0.4, octave: 0.35, gain: 0.5, program: 4 },
  organ: { label: "Organ", wave: "square", attack: 0.01, decay: 0.05, sustain: 0.85, release: 0.08, cutoff: 2600, octave: 0.5, gain: 0.28, program: 16 },
  pluck: { label: "Pluck", wave: "sawtooth", attack: 0.002, decay: 0.28, sustain: 0.02, release: 0.2, cutoff: 3400, gain: 0.32, program: 24 },
  bass: { label: "Bass", wave: "sawtooth", attack: 0.006, decay: 0.3, sustain: 0.6, release: 0.12, cutoff: 700, gain: 0.5, program: 33 },
  pad: { label: "Pad", wave: "sawtooth", attack: 0.45, decay: 0.6, sustain: 0.75, release: 0.9, cutoff: 1800, detune: 9, gain: 0.22, program: 89 },
  lead: { label: "Lead", wave: "square", attack: 0.01, decay: 0.1, sustain: 0.7, release: 0.12, cutoff: 4200, detune: 5, gain: 0.26, program: 80 },
  bell: { label: "Bell", wave: "sine", attack: 0.002, decay: 1.6, sustain: 0, release: 0.6, octave: 0.4, gain: 0.45, program: 14 },
  drums: { label: "Drum kit", kind: "drums", wave: "sine", attack: 0, decay: 0, sustain: 0, release: 0, gain: 0.8, program: 0 },
};

/** The notes the drum kit answers to (General MIDI numbering). */
export const DRUM_NAMES: Record<number, string> = {
  35: "Kick", 36: "Kick", 37: "Side stick", 38: "Snare", 39: "Clap", 40: "Snare", 41: "Low tom", 42: "Closed hat", 43: "Low tom", 44: "Pedal hat",
  45: "Mid tom", 46: "Open hat", 47: "Mid tom", 48: "High tom", 49: "Crash", 50: "High tom", 51: "Ride", 53: "Ride bell", 56: "Cowbell",
};

/** The notes shown as rows when editing a drum track: the common kit pieces, low to high. */
export const DRUM_ROWS: number[] = [36, 37, 38, 39, 41, 42, 44, 45, 46, 48, 49, 51, 56];

export function isDrums(spec: InstrumentSpec | undefined): boolean {
  return spec?.kind === "drums";
}

/** A good built-in instrument for a General MIDI program (or the drum kit for channel 10, which is 9 here). */
export function instrumentForProgram(program: number, channel: number): string {
  if (channel === 9) return "drums";
  if (program <= 3) return "piano";
  if (program <= 7) return "epiano";
  if (program <= 15) return "bell";
  if (program <= 23) return "organ";
  if (program <= 31) return "pluck";
  if (program <= 39) return "bass";
  if (program <= 55) return "pad";
  if (program <= 79) return "lead";
  if (program <= 95) return program >= 88 ? "pad" : "lead";
  return "pluck";
}
