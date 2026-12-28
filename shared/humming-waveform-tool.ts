import { HUMMING_MAX_NOTES, type HummingModelRhythm, type HummingNote } from '../src/types/humming.js';

const time = { type: 'number', minimum: 0 } as const;
export const hummingWaveformTool = {
  type: 'function',
  function: {
    name: 'submitHummingTranscription',
    description: 'Submit the lead melody as non-overlapping notes ordered by start time.',
    parameters: {
      type: 'object',
      properties: {
        notes: {
          type: 'array',
          maxItems: HUMMING_MAX_NOTES,
          description: 'One entry per audible note. Use an empty array for silence or when no melody can be identified.',
          items: {
            type: 'object',
            properties: {
              pitchMidi: { type: 'integer', minimum: 21, maximum: 108, description: 'MIDI pitch. Middle C is 60.' },
              startSeconds: { ...time, description: 'Seconds from the start of the recording.' },
              endSeconds: { ...time, description: 'Seconds from the start of the recording; after startSeconds and no later than the next note\'s start.' },
              pitchBendsCents: {
                type: 'array', minItems: 2, maxItems: 5,
                items: { type: 'number', minimum: -1200, maximum: 1200 },
                description: 'For a supported pitch contour, give two to five evenly spaced estimates from start to end, in cents relative to pitchMidi. Omit if the contour has insufficient evidence.',
              },
              uncertain: { type: 'boolean', description: 'True when the pitch or boundaries are a guess.' },
            },
            required: ['pitchMidi', 'startSeconds', 'endSeconds'],
            additionalProperties: false,
          },
        },
        bpm: { type: ['number', 'null'], minimum: 20, maximum: 400, description: 'Estimated tempo in beats per minute, or null if the timing does not support one.' },
        timeSignature: { type: ['string', 'null'], description: 'Estimated meter such as 4/4, or null if unclear.' },
      },
      required: ['notes'],
      additionalProperties: false,
    },
  },
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseHummingModelRhythm(value: unknown): HummingModelRhythm | null {
  if (!isRecord(value) || Object.keys(value).some(key => key !== 'bpm' && key !== 'timeSignature')) return null;
  const bpm = value.bpm ?? null;
  const timeSignature = value.timeSignature ?? null;
  if (bpm !== null && (typeof bpm !== 'number' || !Number.isFinite(bpm) || bpm < 20 || bpm > 400)) return null;
  if (timeSignature !== null && (typeof timeSignature !== 'string' || !/^(?:[1-9]|1[0-9]|2[0-4])\/(?:2|4|8|16)$/.test(timeSignature))) return null;
  return { bpm: typeof bpm === 'number' ? bpm : null, timeSignature: typeof timeSignature === 'string' ? timeSignature : null };
}

export function parseHummingToolResult(value: unknown, durationSeconds: number) {
  if (!isRecord(value) || !Array.isArray(value.notes) || value.notes.length > HUMMING_MAX_NOTES) return null;
  const rhythm = parseHummingModelRhythm({ bpm: value.bpm, timeSignature: value.timeSignature });
  if (!rhythm) return null;

  const notes: (Pick<HummingNote, 'pitchMidi' | 'startSeconds' | 'pitchBendsCents' | 'uncertain'> & { endSeconds: number })[] = [];
  let previousEnd = 0;
  for (const note of value.notes) {
    if (!isRecord(note)) return null;
    const { pitchMidi, startSeconds, endSeconds, pitchBendsCents, uncertain } = note;
    if (typeof pitchMidi !== 'number' || !Number.isInteger(pitchMidi) || pitchMidi < 21 || pitchMidi > 108
      || typeof startSeconds !== 'number' || !Number.isFinite(startSeconds) || startSeconds < previousEnd
      || typeof endSeconds !== 'number' || !Number.isFinite(endSeconds)
      || endSeconds <= startSeconds || endSeconds > durationSeconds
      || (uncertain !== undefined && typeof uncertain !== 'boolean')) return null;
    if (pitchBendsCents !== undefined && (
      !Array.isArray(pitchBendsCents) || pitchBendsCents.length < 2 || pitchBendsCents.length > 5
      || pitchBendsCents.some(bend => typeof bend !== 'number' || !Number.isFinite(bend) || Math.abs(bend) > 1200)
    )) return null;
    notes.push({
      pitchMidi, startSeconds, endSeconds,
      ...(Array.isArray(pitchBendsCents) && { pitchBendsCents }),
      ...(uncertain === true && { uncertain: true }),
    });
    previousEnd = endSeconds;
  }
  return { notes, ...rhythm };
}

