import { HUMMING_WAVEFORM_TOOL, hummingWaveformTool, parseHummingToolResult } from '../../shared/humming-waveform-tool';
import type { ChatMsg } from '../agent/loop';
import type { HummingMelodyResult, HummingModelRhythm } from '../types/humming';
import { measureHummingRecording } from './humming-measurement';
import { getActiveLLMCaller } from './llm';
import { getActiveModelConfig } from './llm-config';

const readWaveform = {
  type: 'function' as const,
  function: {
    name: HUMMING_WAVEFORM_TOOL,
    description: 'Measure the current recording and return the pitch and energy of each audio frame.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
};
const submitTranscription = {
  ...hummingWaveformTool,
  function: { ...hummingWaveformTool.function, name: 'submitHummingTranscription' },
};

export async function transcribeHumming(
  recording: Blob,
  signal: AbortSignal,
  onWaveformToolCall?: () => void,
): Promise<{ result: HummingMelodyResult; modelRhythm: HummingModelRhythm; modelVersion: string }> {
  const modelVersion = getActiveModelConfig().model;
  const llm = getActiveLLMCaller({ role: 'humming' });
  const messages: ChatMsg[] = [{
    role: 'system',
    content: 'You transcribe a solo humming recording into notes. The notes become the melody the music agent reads and writes from, so they record what was hummed, not a corrected or improved tune.\n'
      + 'What you receive: analyzeHummingWaveform returns the recording\'s duration and one CSV row per audio frame: time in milliseconds, fractional MIDI pitch (blank when unvoiced), level in dB and high-frequency energy in dB.\n'
      + 'How to read it: a note is one attack. Repeated pitches with separate attacks are separate notes; a dip in level or renewed high-frequency energy can mark a reattack. A continuous slide or vibrato is one note unless there is evidence of a new attack. Fractional MIDI shows the contour; each note takes the nearest whole MIDI pitch it settles on. Silence and breaths are not notes.\n'
      + 'Output: submitHummingTranscription with the notes in time order, not overlapping, in seconds from the start of the recording. Mark a note uncertain when its pitch or boundaries are a guess. With no clear melody, submit empty notes. Give bpm and timeSignature only when the note timing supports them, otherwise null.',
  }, { role: 'user', content: 'Transcribe this humming recording.' }];

  const request = await llm.chatWithTools(messages, [readWaveform], undefined, undefined, signal, false);
  const [call] = request.toolCalls;
  if (request.toolCalls.length !== 1 || call.name !== HUMMING_WAVEFORM_TOOL) throw new Error('invalid_result');

  signal.throwIfAborted();
  onWaveformToolCall?.();
  const { csv, durationSeconds } = await measureHummingRecording(recording, signal);
  messages.push({
    role: 'assistant',
    content: request.content,
    reasoning_content: request.reasoning_content,
    thinking_blocks: request.thinking_blocks,
    ...(request.reasoning_details?.length && { reasoning_details: request.reasoning_details }),
    tool_calls: [{ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } }],
  }, {
    role: 'tool',
    name: call.name,
    tool_call_id: call.id,
    content: `Recording duration: ${durationSeconds} s. CSV columns: time in milliseconds, fractional MIDI pitch (blank if unvoiced), level dB, high-frequency energy dB. Convert milliseconds to seconds for the submitted notes.\n${csv}`,
  });

  const response = await llm.chatWithTools(messages, [submitTranscription], undefined, undefined, signal, false);
  const [submission] = response.toolCalls;
  if (response.toolCalls.length !== 1 || submission.name !== submitTranscription.function.name) {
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
  const first = report.notes[0];
  if (!first) throw new Error('no_melody_detected');

  return {
    result: {
      trimStartSeconds: first.startSeconds,
      melodyDurationSeconds: report.notes.at(-1)!.endSeconds - first.startSeconds,
      notes: report.notes.map(({ endSeconds, ...note }) => ({
        ...note,
        startSeconds: note.startSeconds - first.startSeconds,
        durationSeconds: endSeconds - note.startSeconds,
      })),
      warnings: report.notes.some(note => note.uncertain) ? ['ambiguous_melody'] : [],
    },
    modelRhythm: { bpm: report.bpm, timeSignature: report.timeSignature },
    modelVersion,
  };
}
