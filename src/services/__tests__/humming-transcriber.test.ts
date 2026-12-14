import { beforeEach, expect, it, vi } from 'vitest';
import { transcribeHumming } from '../humming-transcriber';
import { getActiveLLMCaller } from '../llm';
import type { LLMCaller } from '../../agent/loop';

vi.mock('../llm', () => ({ getActiveLLMCaller: vi.fn() }));
vi.mock('../llm-config', () => ({ getActiveModelConfig: () => ({ model: 'deepseek-flash' }) }));

const chatWithTools = vi.fn<LLMCaller['chatWithTools']>();

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getActiveLLMCaller).mockReturnValue({ chatWithTools });
});

const measurement = { framesCsv: '0.00,261.6,0.98,-20,-26,-30', spectraCsv: '0.00,262:0 523:-9', onsetsCsv: '0.25,8', durationSeconds: 2 };

it('sends measurements in one request and uses the agent’s note boundaries', async () => {
  chatWithTools.mockResolvedValueOnce({ content: null, toolCalls: [{
    id: 'submit', name: 'submitHummingTranscription', arguments: JSON.stringify({
      notes: [
        { pitchMidi: 60, startSeconds: 0.25, endSeconds: 0.50, pitchBendsCents: [-65, 12] },
        { pitchMidi: 60, startSeconds: 0.75, endSeconds: 1.25, uncertain: true },
      ],
      bpm: 120,
    }),
  }] });
  const { signal } = new AbortController();
  await expect(transcribeHumming(measurement, signal)).resolves.toEqual({
    result: {
      trimStartSeconds: 0.25, melodyDurationSeconds: 1,
      notes: [
        { pitchMidi: 60, startSeconds: 0, durationSeconds: 0.25, pitchBendsCents: [-65, 12] },
        { pitchMidi: 60, startSeconds: 0.50, durationSeconds: 0.50, uncertain: true },
      ],
      warnings: ['ambiguous_melody'],
    },
    modelRhythm: { bpm: 120, timeSignature: null },
    modelVersion: 'deepseek-flash',
  });
  expect(chatWithTools).toHaveBeenCalledOnce();
  const [messages, tools] = chatWithTools.mock.calls[0];
  expect(messages[0].content).toContain('spacing and integer ratios');
  expect(messages[1].content).toBe(
    'Recording duration in seconds: 2\nOnset candidates\ntime_s,onset_strength\n0.25,8\nSpectral peaks\ntime_s,peaks\n0.00,262:0 523:-9\nFrame measurements\ntime_s,f0_hz,periodicity,rms_db,attack_db,high_band_db\n0.00,261.6,0.98,-20,-26,-30',
  );
  expect(tools.map(tool => tool.function.name)).toEqual(['submitHummingTranscription']);
  // Thinking on, at the low level.
  expect(chatWithTools.mock.calls[0].slice(4, 7)).toEqual([signal, true, 'low']);
});

it('reports no melody when the agent submits no notes', async () => {
  chatWithTools.mockResolvedValueOnce({ content: null, toolCalls: [{
    id: 'submit', name: 'submitHummingTranscription', arguments: '{"notes":[]}',
  }] });
  await expect(transcribeHumming(measurement, new AbortController().signal)).rejects.toThrow('no_melody_detected');
});

it.each([
  'malformed JSON',
  JSON.stringify({ notes: [{ pitchMidi: 60, startSeconds: 0, endSeconds: 3 }] }),
  JSON.stringify({ notes: [{ pitchMidi: 60, startSeconds: 0, endSeconds: 1, pitchBendsCents: [0, 1201] }] }),
  JSON.stringify({ notes: Array.from({ length: 513 }, () => ({ pitchMidi: 60, startSeconds: 0, endSeconds: 1 })) }),
])('rejects unsupported transcription output %#', async output => {
  chatWithTools.mockResolvedValueOnce({ content: null, toolCalls: [{
    id: 'submit', name: 'submitHummingTranscription', arguments: output,
  }] });
  await expect(transcribeHumming(measurement, new AbortController().signal)).rejects.toThrow('invalid_result');
});

it('names the model that answered and records the call in the trace', async () => {
  const submit = { id: 'submit', name: 'submitHummingTranscription', arguments: JSON.stringify({
    notes: [{ pitchMidi: 60, startSeconds: 0.25, endSeconds: 0.5 }],
  }) };
  chatWithTools.mockResolvedValueOnce({ content: null, toolCalls: [submit], servedBy: { model: 'openai/gpt-6.2-sol', provider: 'OpenAI' } });
  const sink = vi.fn();
  const read = await transcribeHumming(measurement, new AbortController().signal, { sink, actor: 'session' });
  expect(read.modelVersion).toBe('openai/gpt-6.2-sol');
  expect(sink.mock.calls.map(([event]) => [event.from, event.to, event.label])).toEqual([
    ['session', 'model', '哼唱转写模型 · 请求 1'],
    ['model', 'session', '哼唱转写模型 · 响应 1 · openai/gpt-6.2-sol'],
  ]);
  expect(sink.mock.calls[0][0].data).toMatchObject({ thinking: true, thinkingLevel: 'low' });

  // A name the stored transcription could not keep falls back to the configured model.
  chatWithTools.mockResolvedValueOnce({ content: null, toolCalls: [submit], servedBy: { model: 'bad name with spaces' } });
  expect((await transcribeHumming(measurement, new AbortController().signal)).modelVersion).toBe('deepseek-flash');
});
