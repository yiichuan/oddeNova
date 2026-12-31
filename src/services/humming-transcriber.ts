import {
  formatHummingEvidenceMessage,
  HUMMING_TRANSCRIPTION_INSTRUCTIONS,
  type HummingEvidence,
} from '../../shared/humming-evidence';
import { hummingWaveformTool, parseHummingToolResult } from '../../shared/humming-waveform-tool';
import type { ChatMsg } from '../agent/loop';
import { traceModel, type AgentTraceSink } from '../lib/agent-trace';
import type { HummingMelodyResult, HummingModelRhythm } from '../types/humming';
import { getActiveLLMCaller } from './llm';
import { getActiveModelConfig } from './llm-config';

export type HummingMeasurement = HummingEvidence & { durationSeconds: number };
/** Where a read records its model call: the trace of the turn and the agent that asked for the read. */
export interface HummingTrace {
  sink: AgentTraceSink;
  actor: 'router' | 'session';
}

// A model name as stored with a transcription (see humming-transfer).
const MODEL_VERSION = /^[a-z0-9][a-z0-9._:/-]{0,127}$/i;
type HummingReport = NonNullable<ReturnType<typeof parseHummingToolResult>>;

/** The submitted notes as a melody that starts at its first note; throws when there are none. */
export function melodyFromReport(report: Pick<HummingReport, 'notes'>): HummingMelodyResult {
  const first = report.notes[0];
  if (!first) throw new Error('no_melody_detected');
  return {
    trimStartSeconds: first.startSeconds,
    melodyDurationSeconds: report.notes.at(-1)!.endSeconds - first.startSeconds,
    notes: report.notes.map(({ endSeconds, ...note }) => ({
      ...note,
      startSeconds: note.startSeconds - first.startSeconds,
      durationSeconds: endSeconds - note.startSeconds,
    })),
    warnings: report.notes.some(note => note.uncertain) ? ['ambiguous_melody'] : [],
  };
}

/**
 * A model reads the frame measurements of a recording into notes. The result
 * names the model that answered, which on the official route the server
 * chooses (GPT-6.2 Sol on AI Gateway, or DeepSeek when that cannot answer).
 */
export async function transcribeHumming(
  { durationSeconds, ...evidence }: HummingMeasurement,
  signal: AbortSignal,
  trace?: HummingTrace,
): Promise<{ result: HummingMelodyResult; modelRhythm: HummingModelRhythm; modelVersion: string }> {
  const config = getActiveModelConfig();
  const caller = getActiveLLMCaller({ role: 'humming' });
  const llm = trace ? traceModel(caller, trace.sink, trace.actor, '哼唱转写模型', config) : caller;
  const messages: ChatMsg[] = [
    { role: 'system', content: HUMMING_TRANSCRIPTION_INSTRUCTIONS },
    { role: 'user', content: formatHummingEvidenceMessage(durationSeconds, evidence) },
  ];
  // Low thinking: the frame tables need reading against each other (onsets,
  // peaks, f0), and the official proxy carries the level to an AI Gateway
  // model as its own low reasoning effort.
  const response = await llm.chatWithTools(messages, [hummingWaveformTool], undefined, undefined, signal, true, 'low');
  const [submission] = response.toolCalls;
  if (response.toolCalls.length !== 1 || submission.name !== hummingWaveformTool.function.name) {
    throw new Error('invalid_result');
  }

  let output: unknown;
  try {
    output = JSON.parse(submission.arguments);
  } catch {
    throw new Error('invalid_result');
  }
  const report = parseHummingToolResult(output, durationSeconds);
  if (!report) throw new Error('invalid_result');
  const served = response.servedBy?.model;
  return {
    result: melodyFromReport(report),
    modelRhythm: { bpm: report.bpm, timeSignature: report.timeSignature },
    modelVersion: served && MODEL_VERSION.test(served) ? served : config.model,
  };
}
