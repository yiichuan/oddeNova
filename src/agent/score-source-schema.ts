// The stored shape of a piece's score (see score-source.ts) and its check.
// Kept free of imports: session transfer validates it on the server too.

export type SourceHeader = Partial<Record<'T' | 'M' | 'L' | 'Q' | 'K', string>>;

/** A value set on one note in the code that the score cannot write; laid over the translation. */
export interface NoteOverride {
  /** The note's onset, in bars from the start of bar 1. */
  at: number;
  field: 'velocity' | 'clip' | 'attack' | 'release';
  value: number;
}

export interface ScoreSource {
  /** The ABC header: title, meter, unit length, tempo, key. */
  header: SourceHeader;
  /** Each ABC voice by layer name: its V: line and its notes from start to end, as written. */
  voices: Record<string, string>;
  /** The drum grid: its meter and each drum voice by layer name (V: line and bars). */
  drums?: { meter?: string; voices: Record<string, string> };
  /** Per layer, the normalized code that belongs to the score: what the layer must read for it to follow the score. */
  generated: Record<string, string>;
  /** Per layer, values set on single notes that the score cannot write. */
  overrides?: Record<string, NoteOverride[]>;
}

const HEADER_FIELDS = ['T', 'M', 'L', 'Q', 'K'];
const MAX_TEXT = 60_000;
const MAX_LAYERS = 32;
const MAX_OVERRIDES = 4096;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isTextMap = (value: unknown): value is Record<string, string> => isRecord(value)
  && Object.keys(value).length <= MAX_LAYERS
  && Object.values(value).every(text => typeof text === 'string' && text.length <= MAX_TEXT);

function isOverride(value: unknown): value is NoteOverride {
  return isRecord(value) && Object.keys(value).every(key => ['at', 'field', 'value'].includes(key))
    && typeof value.at === 'number' && Number.isFinite(value.at) && value.at >= 0
    && ['velocity', 'clip', 'attack', 'release'].includes(String(value.field))
    && typeof value.value === 'number' && Number.isFinite(value.value);
}

/** Whether a stored value is a score source this app wrote. */
export function isScoreSource(value: unknown): value is ScoreSource {
  if (!isRecord(value)) return false;
  if (!Object.keys(value).every(key => ['header', 'voices', 'drums', 'generated', 'overrides'].includes(key))) return false;
  if (!isRecord(value.header) || !Object.entries(value.header).every(([field, text]) =>
    HEADER_FIELDS.includes(field) && typeof text === 'string' && text.length <= 500)) return false;
  if (!isTextMap(value.voices) || !isTextMap(value.generated)) return false;
  if (value.drums !== undefined) {
    if (!isRecord(value.drums) || !Object.keys(value.drums).every(key => key === 'meter' || key === 'voices')) return false;
    if (value.drums.meter !== undefined && (typeof value.drums.meter !== 'string' || value.drums.meter.length > 50)) return false;
    if (!isTextMap(value.drums.voices)) return false;
  }
  if (value.overrides !== undefined) {
    if (!isRecord(value.overrides) || Object.keys(value.overrides).length > MAX_LAYERS) return false;
    if (!Object.values(value.overrides).every(list => Array.isArray(list) && list.length <= MAX_OVERRIDES && list.every(isOverride))) return false;
  }
  return true;
}
