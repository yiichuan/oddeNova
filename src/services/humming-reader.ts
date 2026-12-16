import { getHummingAsset } from '../lib/humming-storage';
import { projectHummingAttachment } from '../lib/humming-transfer';
import {
  HUMMING_AGENT_PREPROCESSING_VERSION,
  isTranscribedHumming,
  type HummingAttachment,
  type TranscribedHumming,
} from '../types/humming';
import { measureHummingRecording } from './humming-measurement';
import { transcribeHumming, type HummingTrace } from './humming-transcriber';
import { understandHumming } from './music-understanding';

/**
 * Reads the melody of one hummed take from its recording on this device. The
 * frame measurements are made here and a model reads them into notes: GPT-6.2
 * Sol on OpenRouter by default, DeepSeek when OpenRouter cannot answer (the
 * official route decides; see server/official-model-route.ts). Qwen hears the
 * recording meanwhile and describes the style. A take read before is returned
 * as it is.
 */
export async function readHummingTake(
  take: HummingAttachment,
  ownerKey: string,
  signal: AbortSignal,
  trace?: HummingTrace,
): Promise<TranscribedHumming> {
  if (isTranscribedHumming(take)) return take;
  const asset = await getHummingAsset(ownerKey, take.id);
  signal.throwIfAborted();
  if (!asset) throw new Error('The recording is no longer on this device.');

  // The style is optional: a failure leaves it out. It runs beside the
  // measurement and the notes and may take until STYLE_WAIT_MS after it
  // started; past that the notes are returned without it.
  const style = new AbortController();
  const abortStyle = () => style.abort();
  signal.addEventListener('abort', abortStyle, { once: true });
  const styleStarted = Date.now();
  const understanding = understandHumming(asset.blob, ownerKey, style.signal).catch(() => undefined);
  try {
    const measurement = await measureHummingRecording(asset.blob, signal);
    signal.throwIfAborted();
    const transcription = await transcribeHumming(measurement, signal, trace);
    const remaining = Math.max(0, STYLE_WAIT_MS - (Date.now() - styleStarted));
    return projected(take, transcription, await settledWithin(understanding, remaining, signal));
  } finally {
    signal.removeEventListener('abort', abortStyle);
    style.abort();
  }
}

function projected(
  take: HummingAttachment,
  { result, modelRhythm, modelVersion }: Awaited<ReturnType<typeof transcribeHumming>>,
  understanding: TranscribedHumming['understanding'] | undefined,
): TranscribedHumming {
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
    ...(understanding && { understanding }),
  });
  if (!read || !isTranscribedHumming(read)) throw new Error('The transcription of the recording was invalid.');
  return read;
}

/**
 * How long the style service has, from its start. It signs the user in on the
 * server and sends the recording across regions to Qwen (about 1 s and 1.5–2 s
 * measured, more on a cold start), so it often answers after the notes; a
 * grace of 1.5 s after the notes left most takes without a style.
 */
const STYLE_WAIT_MS = 10_000;

async function settledWithin<T>(promise: Promise<T | undefined>, ms: number, signal: AbortSignal): Promise<T | undefined> {
  signal.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = () => {};
  const waited = new Promise<undefined>((resolve, reject) => {
    timer = setTimeout(() => resolve(undefined), ms);
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, waited]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

function withoutTakes({ additionalTakes: _additionalTakes, ...take }: HummingAttachment): HummingAttachment {
  return take;
}
