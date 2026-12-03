/**
 * A sample's own loudness contour, measured from its audio (not judged by a listening model).
 *
 * It describes the sound itself, not playback settings: Strudel's attack/decay/sustain/release are
 * applied on top of it. For a GM preset, which plays as long as the note is held, it is measured on
 * a note held for `heldFor` seconds; any other sample plays its whole file.
 */
export interface MeasuredEnvelope {
  /** From the first audible frame to within 6 dB of the peak (half its amplitude), in milliseconds. */
  attackMs: number;
  /** How far it falls in the 0.3 s after its peak, in dB: a pluck that settles into a quiet ring. */
  settleDropDb: number;
  /** How long it stays within 6 dB of its peak, in seconds. */
  heldSeconds: number;
  /** Whether it keeps sounding while held: a pad or organ does, a piano or drum dies away. */
  holds: boolean;
  /** From the peak until it has died away (40 dB down or into its noise floor); null if it never does. */
  decaySeconds: number | null;
  /** From the first audible frame to the last, in seconds. */
  lengthSeconds: number;
  /** The file stops while the sound is still loud. */
  cutOff: boolean;
  /** Separate attacks heard in the file; more than one is a loop, roll or phrase. */
  events: number;
  /** For a GM preset: how long the measured note was held, in seconds. */
  heldFor?: number;
}

const seconds = (value: number) => (value >= 10 ? `${Math.round(value)}s`
  : value >= 0.1 ? `${Math.round(value * 10) / 10}s` : `${Math.max(5, Math.round(value * 200) * 5)}ms`);

/** A short Chinese description of the contour, for people and for the sample retriever. */
export function measuredEnvelopeText(envelope: MeasuredEnvelope): string {
  const attack = envelope.attackMs >= 300
    ? `缓慢渐入，约 ${seconds(envelope.attackMs / 1000)} 到最响`
    : `起音 ${envelope.attackMs < 10 ? '<10' : Math.round(envelope.attackMs / 5) * 5}ms`;
  if (envelope.events > 1) return `${attack}，含 ${envelope.events} 次发声，全长约 ${seconds(envelope.lengthSeconds)}`;
  if (envelope.heldFor !== undefined) {
    if (envelope.holds) {
      return envelope.settleDropDb >= 6
        ? `${attack}，起音后回落约 ${envelope.settleDropDb}dB，之后按住持续发声（试听按住 ${envelope.heldFor}s）`
        : `${attack}，按住时持续发声（试听按住 ${envelope.heldFor}s 未衰减）`;
    }
    return envelope.decaySeconds !== null
      ? `${attack}，按住也会自然衰减，约 ${seconds(envelope.decaySeconds)} 消失`
      : `${attack}，按住时逐渐衰减，${envelope.heldFor}s 内未消失`;
  }
  if (envelope.cutOff) return `${attack}，持续约 ${seconds(envelope.lengthSeconds)} 后被截断`;
  if (envelope.holds) {
    return `${attack}，保持约 ${seconds(envelope.heldSeconds)}`
      + (envelope.decaySeconds !== null ? `，约 ${seconds(envelope.decaySeconds)} 后消失` : '');
  }
  return envelope.decaySeconds !== null
    ? `${attack}，约 ${seconds(envelope.decaySeconds)} 衰减完`
    : `${attack}，全长约 ${seconds(envelope.lengthSeconds)}`;
}

/** The same description in English, for the sample retriever and the main agent. */
export function measuredEnvelopeTextEn(envelope: MeasuredEnvelope): string {
  const attack = envelope.attackMs >= 300
    ? `slow fade-in, peaks after about ${seconds(envelope.attackMs / 1000)}`
    : `attack ${envelope.attackMs < 10 ? '<10' : Math.round(envelope.attackMs / 5) * 5}ms`;
  if (envelope.events > 1) return `${attack}, ${envelope.events} separate hits, about ${seconds(envelope.lengthSeconds)} long in all`;
  if (envelope.heldFor !== undefined) {
    if (envelope.holds) {
      return envelope.settleDropDb >= 6
        ? `${attack}, drops about ${envelope.settleDropDb}dB after the attack, then sustains while held (tested holding ${envelope.heldFor}s)`
        : `${attack}, sustains while held (no decay over a ${envelope.heldFor}s hold)`;
    }
    return envelope.decaySeconds !== null
      ? `${attack}, decays on its own even while held, gone after about ${seconds(envelope.decaySeconds)}`
      : `${attack}, fades gradually while held, still sounding after ${envelope.heldFor}s`;
  }
  if (envelope.cutOff) return `${attack}, cut off after about ${seconds(envelope.lengthSeconds)}`;
  if (envelope.holds) {
    return `${attack}, holds for about ${seconds(envelope.heldSeconds)}`
      + (envelope.decaySeconds !== null ? `, gone after about ${seconds(envelope.decaySeconds)}` : '');
  }
  return envelope.decaySeconds !== null
    ? `${attack}, decays away over about ${seconds(envelope.decaySeconds)}`
    : `${attack}, about ${seconds(envelope.lengthSeconds)} long`;
}
