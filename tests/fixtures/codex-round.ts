// Synthetic replay of 16490de's Studio contract. No account, file, model or real recording.
export const sample = {
  current: { code: 's("bd")', revisionId: 'manual' },
  previous: { code: 's("hh")', revisionId: 'previous' },
  edit: 's("bd").gain(0.5)',
  events: [{ type: 'started', threadId: 'thread', turnId: 'native' },
    { type: 'draft', code: 's("bd").gain(0.5)' },
    { type: 'validating' }, { type: 'candidate', changed: true, token: 'sample' },
    { type: 'completed', revisionId: 'rev-web' }],
  receipt: { revisionId: 'rev-web', status: 'saved', playback: 'played' },
} as const;
export const scenarios = [
  { text: '你好', decision: { reply: '你好。' }, compose: false },
  { text: '改一下', decision: { reply: '你想改哪里？' }, compose: false },
  { text: '比较两版', decision: { name: 'inspectSession', arguments: {
    replyLanguage: 'zh', question: '比较两版', includeSoundCandidates: false } }, compose: false },
  ...['降低音量', '保持原样'].map(text => ({ text, decision: {
    name: 'executeSession', arguments: { replyLanguage: 'zh', instruction: text, needsSynthesis: false },
  }, compose: true })),
];
