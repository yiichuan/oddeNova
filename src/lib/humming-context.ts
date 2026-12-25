import { estimateHummingRhythm } from './humming-rhythm';
import { hummingTakes, projectHummingAttachment } from './humming-transfer';
import { isTranscribedHumming, type HummingAttachment, type TranscribedHumming } from '../types/humming';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const HUMMING_GRID_GUIDANCE = [
  'Quantize the hummed notes and meaningful rests to the score’s beat grid before writing Strudel. Use the coarsest subdivision that preserves the recognizable rhythm, typically eighth or sixteenth notes. Use a triplet subdivision when the rhythm calls for it.',
  'Write small integer @ weights only, as counts of grid slots, and omit @1. For example, in a 4/4 cycle on a sixteenth-note grid the weights add up to 16, so @2 is half a beat and @4 is one beat. Use ~ for rests and one event for a held note. Keep the phrase on its natural number of beats and cycles. Use grid counts for weights instead of milliseconds, centiseconds, or scaled raw duration ratios.',
  'Before committing, check that note and rest weights match the chosen grid and that the phrase still sounds like the recording.',
].join(' ');

export function midiToNoteName(midi: number): string {
  return `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

function roundForPrompt(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function buildHummingWaveformReport(attachment: TranscribedHumming) {
  const { trimStartSeconds, transcription } = attachment;
  const rhythm = transcription.engine === 'audio-llm'
    ? {
      tempo: transcription.modelRhythm.bpm === null ? null : { bpm: transcription.modelRhythm.bpm },
      meter: transcription.modelRhythm.timeSignature === null ? null : { time_signature: transcription.modelRhythm.timeSignature },
    }
    : estimateHummingRhythm(transcription.notes, trimStartSeconds);
  let previousEnd = 0;
  return {
    engine: transcription.modelVersion,
    recording_duration_seconds: roundForPrompt(attachment.recordingDurationSeconds),
    melody_start_seconds: roundForPrompt(trimStartSeconds),
    melody_end_seconds: roundForPrompt(trimStartSeconds + attachment.melodyDurationSeconds),
    tempo: rhythm.tempo,
    meter: rhythm.meter,
    warnings: transcription.warnings,
    notes: transcription.notes.map(note => {
      const end = note.startSeconds + note.durationSeconds;
      const rest = Math.max(0, note.startSeconds - previousEnd);
      previousEnd = Math.max(previousEnd, end);
      return {
        pitch: midiToNoteName(note.pitchMidi),
        midi: note.pitchMidi,
        start_seconds: roundForPrompt(trimStartSeconds + note.startSeconds),
        end_seconds: roundForPrompt(trimStartSeconds + end),
        duration_seconds: roundForPrompt(note.durationSeconds),
        rest_before_seconds: roundForPrompt(rest),
        ...(note.levelDb !== undefined ? { relative_level_db: note.levelDb } : {}),
        ...(note.pitchBendsCents ? { pitch_contour_cents: note.pitchBendsCents } : {}),
        ...(note.uncertain ? { uncertain_pitch: true } : {}),
      };
    }),
  };
}

/**
 * One take as Router sees it: tempo, meter, size, range, the opening pitches
 * and the style. Note timing stays out; the full reading goes to the Session
 * Agent with the brief.
 */
export function summarizeHummingTake(take: HummingAttachment, openingNotes: number): string {
  if (!isTranscribedHumming(take)) return 'melody not read yet';
  const report = buildHummingWaveformReport(take);
  const pitches = [...report.notes].sort((a, b) => a.midi - b.midi);
  const low = pitches[0]?.pitch;
  const high = pitches.at(-1)?.pitch;
  const opening = report.notes.slice(0, openingNotes).map(note => note.pitch).join(' ');
  return [
    report.tempo && `~${report.tempo.bpm} BPM`,
    report.meter && report.meter.time_signature,
    `${report.notes.length} notes over ${roundForPrompt(take.melodyDurationSeconds)} s, range ${low === high ? low : `${low}–${high}`}`,
    `opens ${opening}${report.notes.length > openingNotes ? ' …' : ''}`,
    take.transcription.warnings.includes('ambiguous_melody') && 'some pitches uncertain',
    take.understanding && `style: ${take.understanding.melodyStyle}`,
  ].filter(Boolean).join('; ');
}

/** Opening pitches shown for a take in the conversation history. */
const HISTORY_OPENING_NOTES = 16;

/**
 * A message's hummed takes as later turns see them: one summary line per
 * take, with its number for readHumming when known.
 */
export function summarizeHumming(rawAttachment: HummingAttachment | undefined, numbers: (number | undefined)[] = []): string {
  const attachment = rawAttachment && projectHummingAttachment(rawAttachment);
  if (!attachment) return '';
  const takes = hummingTakes(attachment);
  const label = (index: number) => numbers[index] === undefined ? `take ${index + 1}` : `take #${numbers[index]}`;
  const numbered = numbers.filter(number => number !== undefined);
  return [
    `[hummed recording, ${takes.length === 1 ? 'one take' : `${takes.length} takes`}${numbered.length ? ` (${numbered.map(number => `#${number}`).join(', ')})` : ''}`,
    ...takes.map((take, index) => ` ${label(index)}: ${summarizeHummingTake(take, HISTORY_OPENING_NOTES)}`),
  ].join('\n') + ']';
}

/** The melody read from one take, with its style reference; null for a take not read. */
export function buildHummingTakeReport(take: HummingAttachment) {
  if (!isTranscribedHumming(take)) return null;
  return { ...buildHummingWaveformReport(take), interpretation_reference: take.understanding ?? null };
}

/**
 * How the Session Agent carries hummed takes into the score; sent with the
 * readings in the brief.
 */
export const HUMMING_BRIEF_GUIDANCE = [
  'Each reading is a transcription of a take the user hummed: notes with their times in the recording, rests, pitch contours, and tempo and meter estimates. Note times are relative to the recording start; subtract melody_start_seconds for phrase-relative placement.',
  'Reproduce the transcribed melody faithfully, including repeated attacks, held notes and rests, unless the brief asks for a variation or pitch correction. Use pitch contours to tell slides from repeated notes. Tempo and meter are estimates: when the pulse is ambiguous, follow the note timing; fit an edit to the project tempo, or choose a suitable tempo for a new piece.',
  'interpretation_reference, when present, describes the melody style; let it guide the hummed layer’s sound and articulation. Several takes are separate phrases in recording order; combine them as the brief says.',
  HUMMING_GRID_GUIDANCE,
].join(' ');
