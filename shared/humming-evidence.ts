// The frame measurements made from a hummed recording on the user's device,
// and how the transcribing model reads them.

export const HUMMING_EVIDENCE_COLUMNS = 'time_s,f0_hz,periodicity,rms_db,attack_db,high_band_db';

export interface HummingEvidence {
  framesCsv: string;
  onsetsCsv: string;
  spectraCsv: string;
}

const EVIDENCE_GUIDE = `The frame table is measured from the mono recording. f0_hz is a candidate fundamental, with normalized autocorrelation periodicity from 0 to 1. Both fields are blank when the estimator found no reliable candidate. rms_db is the overall level. attack_db is short-frame high-frequency-weighted energy from waveform differences. high_band_db is spectral energy above 1.5 kHz. Peaks are frequency in Hz paired with amplitude in dB relative to the strongest bin in the frame. The onset table lists candidate attacks with short-window energy rise in dB.
Check the fundamental against the spacing and integer ratios of spectral peaks, since loud harmonics can lie above it. Use the stable part of the sound to choose the nearest twelve-tone MIDI pitch at A4 = 440 Hz.
Start with the onset table. At each candidate, inspect nearby frames for renewed sound and use supported attacks as note boundaries, including attacks at the same pitch during continuous voicing. Keep a continuous slide or vibrato together unless an independent attack or a sustained new pitch supports a boundary.
Follow the lead voice through overlapping sound. When its pitch or boundary is ambiguous, choose the interpretation best supported by nearby frames and mark that note uncertain. Leave breath and silence out of the melody.`;

/** For the model that reads the measurements: GPT-6.2 Sol on OpenRouter by default, DeepSeek when it cannot answer. */
export const HUMMING_TRANSCRIPTION_INSTRUCTIONS = `Transcribe the lead humming voice for the music agent. Preserve sung pitches, attacks and timing.
${EVIDENCE_GUIDE}`;

/** The measurements as the text of a user message. */
export function formatHummingEvidenceMessage(durationSeconds: number, evidence: HummingEvidence): string {
  return `Recording duration in seconds: ${durationSeconds}\nOnset candidates\ntime_s,onset_strength\n${evidence.onsetsCsv}\nSpectral peaks\ntime_s,peaks\n${evidence.spectraCsv}\nFrame measurements\n${HUMMING_EVIDENCE_COLUMNS}\n${evidence.framesCsv}`;
}
