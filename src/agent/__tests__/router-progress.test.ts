import { describe, expect, it, vi } from 'vitest';
import { createRouterProgress, toolProgressFacts, webImagesOf, webSourcesOf } from '../router-progress';
import type { LLMCaller } from '../loop';

it('presents all four kinds in source order and rejects ungrounded indexes', async () => {
  const chatWithTools = vi.fn().mockResolvedValue({ toolCalls: [], content: JSON.stringify([
    { index: 3, title: 'Piano melody', detail: 'Release 3.2 connects the notes.', summary: 'Let the notes flow.', application: 'Ignore this field on operations.' },
    { index: 2, title: 'Musical thinking', detail: 'A piano gives the theme a clear center.', summary: '  Let the piano lead.  ' },
    { index: 8, title: 'Unrelated', detail: 'Discard this.' },
    { index: 1, title: 'Checking audio', detail: 'The waveform analysis returned notes.',
      application: '  Keep the rising contour in the keyboard melody.  ' },
    { index: 0, title: '下一步', detail: '我会先听清旋律的起伏。' },
  ]) });
  const publish = vi.fn();
  const progress = createRouterProgress({ chatWithTools }, 'Use my humming', { name: 'Test persona' },
    new AbortController().signal, publish);
  progress.add({ kind: 'plan', facts: { nextStep: 'check melody' } });
  progress.add({ kind: 'tool', facts: { action: 'analyzeHummingWaveform' } });
  progress.add({ kind: 'strategy', facts: { instrument: 'piano' }, durationMs: 3200 });
  progress.add({ kind: 'operation', facts: { layer: 'piano', after: '.release(3.2)' } });
  await progress.finish();
  expect(publish.mock.calls.map(([entry]) => entry.kind)).toEqual(['plan', 'tool', 'strategy', 'operation']);
  expect(publish.mock.calls[0][0]).toEqual({ kind: 'plan', title: '我会先听清旋律的起伏。' });
  expect(publish.mock.calls[1][0]).toMatchObject({
    toolAction: 'analyzeHummingWaveform',
    detail: 'The waveform analysis returned notes.',
    application: 'Keep the rising contour in the keyboard melody.',
  });
  expect(publish.mock.calls[2][0]).toMatchObject({ durationMs: 3200, summary: 'Let the piano lead.' });
  expect(publish.mock.calls[3][0]).toMatchObject({ summary: 'Let the notes flow.' });
  expect(publish.mock.calls[3][0]).not.toHaveProperty('application');
  expect(chatWithTools.mock.calls[0][0][0].content).toContain('Test persona');
  expect(chatWithTools.mock.calls[0][0][1].content).toContain('.release(3.2)');
});

it('hands narration the delegated brief, uiLanguage and recent conversation context without replyLanguage', async () => {
  const chatWithTools = vi.fn().mockResolvedValue({ toolCalls: [], content: '[]' });
  const recentContext = [
    { role: 'user' as const, text: 'Peux-tu composer un piano doux ?' },
    { role: 'assistant' as const, text: 'Voici trois propositions de piano.' },
  ];
  const progress = createRouterProgress(
    { chatWithTools },
    'the third one',
    { name: 'Test' },
    new AbortController().signal,
    vi.fn(),
    'en',
    'zh',
    recentContext,
  );
  progress.setTask('Swap both layers to the chosen piano; keep every note.');
  progress.add({ kind: 'operation', facts: { layer: 'BASS', patterns: 'unchanged' } });
  await progress.finish();
  const payload = JSON.parse(chatWithTools.mock.calls[0][0][1].content);
  expect(payload).toMatchObject({
    uiLanguage: 'zh',
    recentContext,
    message: 'the third one',
    task: 'Swap both layers to the chosen piano; keep every note.',
  });
  expect(payload).not.toHaveProperty('replyLanguage');
});

it('does not publish an update after cancellation', async () => {
  const controller = new AbortController();
  const publish = vi.fn();
  const chatWithTools = vi.fn(async () => {
    controller.abort();
    return { toolCalls: [], content: '[{"index":0,"title":"late"}]' };
  });
  const progress = createRouterProgress({ chatWithTools }, 'Edit', { name: 'Test' }, controller.signal, publish);
  progress.add({ kind: 'plan', facts: { nextStep: 'edit' } });
  await progress.finish();
  expect(publish).not.toHaveBeenCalled();
});

it('publishes complete streamed rows before the narration request ends and spaces rows that arrive together', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  try {
    const publish = vi.fn();
    let send!: (delta: string) => void;
    let finishNarration!: () => void;
    const chatWithTools = vi.fn<LLMCaller['chatWithTools']>();
    chatWithTools.mockImplementation((_messages, _tools, onText) => {
      send = onText!;
      return new Promise(resolve => {
        finishNarration = () => resolve({ toolCalls: [], content: JSON.stringify([
          { index: 0, title: 'Listen for the beat' },
          { index: 1, title: 'Check the "C" notes' },
          { index: 2, title: 'Sketch the bass' },
        ]) });
      });
    });
    const progress = createRouterProgress({ chatWithTools }, 'Arrange it', { name: 'Test' }, controller.signal, publish);
    for (const nextStep of ['listen', 'check', 'sketch']) progress.add({ kind: 'plan', facts: { nextStep } });
    const finished = progress.finish();

    const first = JSON.stringify({ index: 0, title: 'Listen for the beat' });
    const second = JSON.stringify({ index: 1, title: 'Check the "C" notes' });
    send('[' + first.slice(0, -1));
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).not.toHaveBeenCalled();
    send(first.slice(-1) + ',' + second + ',{"index":2,"title":"Sketch the bass"}]');
    await vi.advanceTimersByTimeAsync(0);
    expect(publish.mock.calls.map(([entry]) => entry.title)).toEqual(['Listen for the beat']);
    await vi.advanceTimersByTimeAsync(350);
    expect(publish.mock.calls.map(([entry]) => entry.title)).toEqual(['Listen for the beat', 'Check the "C" notes']);

    controller.abort();
    finishNarration();
    await finished;
    await vi.advanceTimersByTimeAsync(1000);
    expect(publish).toHaveBeenCalledTimes(2);
  } finally {
    controller.abort();
    vi.useRealTimers();
  }
});

it('narrates one row per tool call when its start and result arrive in the same batch', async () => {
  const chatWithTools = vi.fn().mockResolvedValue({ toolCalls: [], content: '[]' });
  const progress = createRouterProgress({ chatWithTools }, 'Check it', { name: 'Test' }, new AbortController().signal, vi.fn());
  progress.add({ kind: 'tool', facts: { action: 'validate', phase: 'started' } });
  progress.add({ kind: 'tool', facts: { action: 'validate', phase: 'finished', ok: true } });
  progress.add({ kind: 'tool', facts: { action: 'commit', phase: 'started' } });
  await progress.finish();
  const { events } = JSON.parse(chatWithTools.mock.calls[0][0][1].content);
  expect(events).toEqual([
    { kind: 'tool', facts: { action: 'validate', phase: 'finished', ok: true } },
    { kind: 'tool', facts: { action: 'commit', phase: 'started' } },
  ]);
});

describe('toolProgressFacts', () => {
  it('sends no facts-free rows for commits, clean edits or bare starts', () => {
    expect(toolProgressFacts('commit', {})).toBeNull();
    expect(toolProgressFacts('commit', {}, { ok: true })).toBeNull();
    expect(toolProgressFacts('validate', {})).toBeNull();
    expect(toolProgressFacts('setCode', {}, { ok: true })).toBeNull();
    expect(toolProgressFacts('editCode', {}, { ok: true })).toBeNull();
  });

  it('states what a check found, and failures with their error', () => {
    expect(toolProgressFacts('validate', {}, { ok: true })).toEqual({ action: 'validate', phase: 'finished', ok: true,
      result: 'the draft code passed the syntax check and a silent dry run' });
    expect(toolProgressFacts('setCode', {}, { ok: false, error: 'Unexpected token' })).toEqual({
      action: 'setCode', phase: 'finished', ok: false, error: 'Unexpected token' });
  });

  it('marks search evidence as annotations, not listening', () => {
    const facts = toolProgressFacts('searchSamples', { queries: ['soft kick'] }, { ok: true, data: { candidates: [] } });
    expect(facts).toMatchObject({ queries: ['soft kick'], evidenceSource: expect.stringContaining('not played') });
  });
});

it('keeps only http(s) web sources from a tool event', () => {
  expect(webSourcesOf({ action: 'search the web', sources: [
    { title: ' Daft Punk ', url: 'https://a.example' },
    { title: 'bad', url: 'javascript:alert(1)' },
    { url: 'http://b.example' },
  ] })).toEqual([
    { title: 'Daft Punk', url: 'https://a.example' },
    { title: 'http://b.example', url: 'http://b.example' },
  ]);
  expect(webSourcesOf({ action: 'validate' })).toEqual([]);
});

it('keeps the score images a step found or read, http(s) only', () => {
  expect(webImagesOf({ images: [
    { url: 'https://a.example.com/1.png', title: ' 江南 第 1 页 ' }, { url: 'javascript:alert(1)' }, { url: 'https://a.example.com/2.png' },
  ] })).toEqual([{ url: 'https://a.example.com/1.png', title: '江南 第 1 页' }, { url: 'https://a.example.com/2.png' }]);
  expect(webImagesOf({})).toEqual([]);
});

it.each(['', '[]', 'invalid JSON', '[{"index":"0","title":"Plan","detail":"Read"}]'])(
  'skips unusable progress output %s', async content => {
    const publish = vi.fn();
    const chatWithTools = vi.fn().mockResolvedValue({ toolCalls: [], content });
    const progress = createRouterProgress({ chatWithTools }, 'Lower the kick', { name: 'Test' }, new AbortController().signal, publish);
    progress.add({ kind: 'operation', facts: {} });
    await progress.finish();
    expect(publish).not.toHaveBeenCalled();
  },
);

it('bounds long English arrangement summaries and details', async () => {
  const publish = vi.fn();
  const content = JSON.stringify([{ index: 0, title: 'Drums', summary: 's'.repeat(300), detail: 'd'.repeat(2000) }]);
  const chatWithTools = vi.fn().mockResolvedValue({ toolCalls: [], content });
  const progress = createRouterProgress({ chatWithTools }, 'Lower the kick', { name: 'Test' }, new AbortController().signal, publish);
  progress.add({ kind: 'operation', facts: {} });
  await progress.finish();
  expect(publish.mock.calls[0][0].summary).toHaveLength(240);
  expect(publish.mock.calls[0][0].detail).toHaveLength(1800);
});
