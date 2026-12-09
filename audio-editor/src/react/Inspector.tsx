import { useId, type ReactNode } from "react";
import { effectsOffered, instrumentChoices } from "../core/config";
import {
  EFFECTS, MAX_SPEED, MIN_SPEED, addTrack, alignClip, closeGaps, duplicateClip, effectAmount, findClip, formatTime, moveClip, removeClip, removeTrack, rippleRemove, setMaster, setSpeed, setTrackEffect, splitClip, trimEnd, updateClip, updateTrack,
  type Alignment, type Clip, type EffectType, type Timeline, type Track,
} from "../core/timeline";
import { useCx, useEditor } from "./context";

interface Props {
  timeline: Timeline;
  clipId: string | null;
  /** The track to show when no clip is chosen (the armed one). */
  fallbackTrack: Track | null;
  playhead: number;
  onEdit: (next: Timeline, select?: string | null) => void;
  onLive: (next: Timeline) => void;
  onCommit: (before?: Timeline) => void;
  onAuditionInstrument: (instrument: string) => void;
}

/** A slider whose changes show at once but make one undo step when let go. */
function Range({ label, value, min, max, step, show, onLive, onCommit, disabled }: { label: string; value: number; min: number; max: number; step: number; show: (v: number) => string; onLive: (v: number) => void; onCommit: () => void; disabled?: boolean }) {
  const uid = useId();
  const cx = useCx();
  return (
    <div className="ae-field ae-field--range">
      <label htmlFor={uid}>{label}</label>
      <input id={uid} className={cx("input", "ae-input")} type="range" min={min} max={max} step={step} value={value} disabled={disabled} aria-valuetext={show(value)}
        onChange={(e) => onLive(Number(e.target.value))} onPointerUp={onCommit} onKeyUp={onCommit} onBlur={onCommit} />
      <output className="ae-field__value" htmlFor={uid}>{show(value)}</output>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="ae-section" aria-labelledby={id}>
      <h3 id={id} className="ae-subheading">{title}</h3>
      {children}
    </section>
  );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const panText = (v: number) => (Math.abs(v) < 0.01 ? "C" : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`);

/** Settings for the chosen clip, its track, and the whole mix. */
export function Inspector({ timeline, clipId, fallbackTrack, playhead, onEdit, onLive, onCommit, onAuditionInstrument }: Props) {
  const { config, t } = useEditor();
  const cx = useCx();
  const uid = useId();
  const f = config.features;
  const found = findClip(timeline, clipId);
  const clip = found?.clip ?? null;
  const track = found?.track ?? (fallbackTrack ? timeline.tracks.find((tr) => tr.id === fallbackTrack.id) ?? null : null);
  const btn = cx("button", "ae-button");
  const btn2 = cx("buttonSecondary", "ae-button ae-button--secondary");
  const input = cx("input", "ae-input");
  const offered = effectsOffered(config);
  const patchClip = (patch: Partial<Clip>) => (clip ? updateClip(timeline, clip.id, patch) : timeline);
  const sec = (ms: number) => (ms / 1000).toFixed(2);
  const secs = (value: string) => Math.max(0, Math.round(Number(value) * 1000));

  return (
    <section className={cx("panel", "ae-panel ae-inspector")} aria-labelledby={`${uid}-h`}>
      <h2 id={`${uid}-h`} className={cx("heading", "ae-heading")}>{t("settings")}</h2>

      {clip && track ? (
        <Section title={t("clipHeading")}>
          <div className="ae-field">
            <label htmlFor={`${uid}-name`}>{t("clipName")}</label>
            <input id={`${uid}-name`} className={input} type="text" maxLength={80} value={clip.name ?? ""} placeholder={t("clipHeading")} onChange={(e) => onLive(patchClip({ name: e.target.value }))} onBlur={() => onCommit()} />
          </div>
          <div className="ae-row">
            <div className="ae-field">
              <label htmlFor={`${uid}-start`}>{t("startAt")}</label>
              <input id={`${uid}-start`} className={input} type="number" min={0} step={0.01} value={sec(clip.start_ms)} onChange={(e) => onEdit(moveClip(timeline, clip.id, secs(e.target.value)))} />
            </div>
            <div className="ae-field">
              <label htmlFor={`${uid}-len`}>{t("length")}</label>
              <input id={`${uid}-len`} className={input} type="number" min={0.05} step={0.01} value={sec(clip.duration_ms)} disabled={!f.trim} onChange={(e) => onEdit(trimEnd(timeline, clip.id, clip.start_ms + secs(e.target.value)))} />
            </div>
          </div>
          {f.volume ? <Range label={t("gain")} value={clip.volume ?? 1} min={0} max={2} step={0.01} show={pct} onLive={(v) => onLive(patchClip({ volume: v }))} onCommit={() => onCommit()} /> : null}
          {f.pan ? <Range label={t("pan")} value={clip.pan ?? 0} min={-1} max={1} step={0.01} show={panText} onLive={(v) => onLive(patchClip({ pan: v }))} onCommit={() => onCommit()} /> : null}
          {f.fades ? (
            <>
              <Range label={t("fadeIn")} value={clip.fade_in_ms} min={0} max={Math.min(clip.duration_ms, 10_000)} step={50} show={(v) => `${(v / 1000).toFixed(2)} s`} onLive={(v) => onLive(patchClip({ fade_in_ms: v }))} onCommit={() => onCommit()} />
              <Range label={t("fadeOut")} value={clip.fade_out_ms} min={0} max={Math.min(clip.duration_ms, 10_000)} step={50} show={(v) => `${(v / 1000).toFixed(2)} s`} onLive={(v) => onLive(patchClip({ fade_out_ms: v }))} onCommit={() => onCommit()} />
            </>
          ) : null}
          {f.speed && clip.asset_id ? <Range label={t("speed")} value={clip.speed ?? 1} min={MIN_SPEED} max={MAX_SPEED} step={0.05} show={(v) => `${v.toFixed(2)}×`} onLive={(v) => onLive(setSpeed(timeline, clip.id, v))} onCommit={() => onCommit()} /> : null}
          {clip.asset_id && f.speed && (clip.speed ?? 1) !== 1 ? <p className="ae-hint">{t("speedPitchHint")}</p> : null}
          {track.kind === "midi" ? <p className="ae-hint">{t("midiClipHint")}</p> : null}
          <div className={cx("actions", "ae-actions")}>
            {f.split ? <button type="button" className={btn} onClick={() => { const r = splitClip(timeline, clip.id, playhead); if (r) onEdit(r.timeline, r.clipId); }} disabled={playhead <= clip.start_ms + 50 || playhead >= clip.start_ms + clip.duration_ms - 50} title={formatTime(playhead)}>{t("split")}</button> : null}
            {f.arrange ? <button type="button" className={btn2} onClick={() => { const r = duplicateClip(timeline, clip.id); if (r) onEdit(r.timeline, r.clipId); }}>{t("duplicate")}</button> : null}
            <button type="button" className={btn2} onClick={() => onEdit(removeClip(timeline, clip.id), null)}>{t("delete")}</button>
            {f.arrange ? <button type="button" className={btn2} onClick={() => onEdit(rippleRemove(timeline, clip.id), null)}>{t("rippleDelete")}</button> : null}
          </div>
          {f.arrange ? (
            <div className="ae-field">
              <span id={`${uid}-align`}>{t("align")}</span>
              <div className="ae-actions" role="group" aria-labelledby={`${uid}-align`}>
                {(["playhead", "previous", "start"] as Alignment[]).map((how) => (
                  <button key={how} type="button" className={btn2} onClick={() => onEdit(alignClip(timeline, clip.id, how, playhead))}>{how === "playhead" ? t("alignPlayhead") : how === "previous" ? t("alignPrevious") : t("alignStart")}</button>
                ))}
                <button type="button" className={btn2} onClick={() => onEdit(closeGaps(timeline, track.id))}>{t("closeGaps")}</button>
              </div>
            </div>
          ) : null}
        </Section>
      ) : null}

      {track ? (
        <Section title={t("trackNamed", { name: track.name })}>
          {f.tracks ? (
            <div className="ae-field">
              <label htmlFor={`${uid}-tname`}>{t("trackName")}</label>
              <input id={`${uid}-tname`} className={input} type="text" maxLength={60} value={track.name} onChange={(e) => onLive(updateTrack(timeline, track.id, { name: e.target.value }))} onBlur={() => onCommit()} />
            </div>
          ) : null}
          {track.kind === "midi" ? (
            <div className="ae-field">
              <label htmlFor={`${uid}-inst`}>{t("instrument")}</label>
              <select id={`${uid}-inst`} className={input} value={track.instrument ?? "piano"} onChange={(e) => { onEdit(updateTrack(timeline, track.id, { instrument: e.target.value })); onAuditionInstrument(e.target.value); }}>
                {instrumentChoices(config).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </div>
          ) : null}
          {f.mixer ? (
            <>
              <Range label={t("volume")} value={track.volume} min={0} max={2} step={0.01} show={pct} onLive={(v) => onLive(updateTrack(timeline, track.id, { volume: v }))} onCommit={() => onCommit()} />
              <Range label={t("pan")} value={track.pan} min={-1} max={1} step={0.01} show={panText} onLive={(v) => onLive(updateTrack(timeline, track.id, { pan: v }))} onCommit={() => onCommit()} />
              <div className="ae-actions">
                <button type="button" className={btn2} aria-pressed={track.muted} onClick={() => onEdit(updateTrack(timeline, track.id, { muted: !track.muted }))}>{track.muted ? t("unmute") : t("mute")}</button>
                <button type="button" className={btn2} aria-pressed={track.solo} onClick={() => onEdit(updateTrack(timeline, track.id, { solo: !track.solo }))}>{track.solo ? t("unsolo") : t("solo")}</button>
              </div>
            </>
          ) : null}
          {offered.length ? (
            <details className="ae-details">
              <summary>{t("effects")}{track.effects.length ? ` (${track.effects.length})` : ""}</summary>
              {offered.map((type: EffectType) => {
                const spec = EFFECTS[type];
                const amount = effectAmount(track, type);
                const show = (v: number) => (spec.unit === "Hz" ? (v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`) : pct(v));
                return <Range key={type} label={t(`effect_${type}`)} value={amount} min={spec.min} max={spec.max} step={spec.step} show={show} onLive={(v) => onLive(setTrackEffect(timeline, track.id, { type, amount: v }))} onCommit={() => onCommit()} />;
              })}
              <p className="ae-hint">{t("effectsHint")}</p>
            </details>
          ) : null}
          {f.tracks && timeline.tracks.length > 1 && track.clips.length === 0 ? <button type="button" className={btn2} onClick={() => onEdit(removeTrack(timeline, track.id), null)}>{t("removeTrack")}</button> : null}
        </Section>
      ) : null}

      <Section title={t("mixHeading")}>
        {f.mixer ? <Range label={t("masterVolume")} value={timeline.master_volume} min={0} max={2} step={0.01} show={pct} onLive={(v) => onLive(setMaster(timeline, { master_volume: v }))} onCommit={() => onCommit()} /> : null}
        {f.tracks ? (
          <div className={cx("actions", "ae-actions")}>
            <button type="button" className={btn2} onClick={() => onEdit(addTrack(timeline, "audio"))} disabled={timeline.tracks.length >= config.limits.maxTracks}>{t("newAudioTrack")}</button>
            {f.midi ? <button type="button" className={btn2} onClick={() => onEdit(addTrack(timeline, "midi"))} disabled={timeline.tracks.length >= config.limits.maxTracks}>{t("newMidiTrack")}</button> : null}
          </div>
        ) : null}
      </Section>
    </section>
  );
}
