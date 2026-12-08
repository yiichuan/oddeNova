import { getHummingAsset } from '../lib/humming-storage';
import { projectHummingAttachment } from '../lib/humming-transfer';
import {
  HUMMING_AGENT_PREPROCESSING_VERSION,
  isTranscribedHumming,
  type HummingAttachment,
  type TranscribedHumming,
} from '../types/humming';
import { transcribeHumming } from './humming-transcriber';
import { understandHumming } from './music-understanding';

/**
 * Reads the melody of one hummed take from its recording on this device: the
 * notes, transcribed by the active model from frame measurements, and a style
 * description when the style service answers. A take read before is returned
 * as it is.
 */
export async function readHummingTake(
  take: HummingAttachment,
  ownerKey: string,
  signal: AbortSignal,
): Promise<TranscribedHumming> {
  if (isTranscribedHumming(take)) return take;
  const asset = await getHummingAsset(ownerKey, take.id);
  signal.throwIfAborted();
  if (!asset) throw new Error('The recording is no longer on this device.');

  // The style is optional: a failure leaves it out, and a slow answer cannot
  // hold up the read beyond a short grace after the notes are in.
  const style = new AbortController();
  const abortStyle = () => style.abort();
  signal.addEventListener('abort', abortStyle, { once: true });
  const understanding = understandHumming(asset.blob, ownerKey, style.signal).catch(() => undefined);
  try {
    const { result, modelRhythm, modelVersion } = await transcribeHumming(asset.blob, signal);
    const read = projectHummingAttachment({
      ...withoutTakes(take),
      trimStartSeconds: result.trimStartSeconds,
      melodyDurationSeconds: result.melodyDurationSeconds,
      transcription: {
        engine: 'audio-llm',
        modelRhythm,
        modelVersion,
        preprocessingVersion: HUMMING_AGENT_PREPROCESSING_VERSION,
        notes: result.notes,
        warnings: result.warnings,
      },
      ...(await settledWithin(understanding, STYLE_GRACE_MS, signal).then(found => found && { understanding: found })),
    });
    if (!read || !isTranscribedHumming(read)) throw new Error('The transcription of the recording was invalid.');
    return read;
  } finally {
    signal.removeEventListener('abort', abortStyle);
    style.abort();
  }
}

const STYLE_GRACE_MS = 1500;

async function settledWithin<T>(promise: Promise<T | undefined>, ms: number, signal: AbortSignal): Promise<T | undefined> {
  const grace = new Promise<undefined>(resolve => {
    AbortSignal.timeout(ms).addEventListener('abort', () => resolve(undefined), { once: true });
  });
  const settled = await Promise.race([promise, grace]);
  signal.throwIfAborted();
  return settled;
}

function withoutTakes({ additionalTakes: _additionalTakes, ...take }: HummingAttachment): HummingAttachment {
  return take;
}
