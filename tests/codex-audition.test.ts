import { expect, it } from 'vitest';
import { soundPreview } from '../server/codex/sound-preview';
import { materials } from '../server/codex/materials';
import { auditionWorkflow } from '../server/codex/workflow';
import { agentTools } from '../music/mcp/agent';

const picks = { verified: true, roles: { keys: ['a', 'b'] },
  choices: ['a', 'b'].map(id => ({ id, sound: id, description: id })) };

it('uses only verified IDs and removes duplicates and previous choices for a new batch', () => {
  const answer = JSON.stringify({ different: true, recommendations: ['bad', 'b', 'b', 'a'].map(id => ({ id, reason: 'soft' })) });
  expect(soundPreview(picks, answer, ['a'])).toEqual({ status: 'ready',
    candidates: [{ variantId: 'b', sound: 'b', description: 'b', reason: 'soft' }] });
  expect(soundPreview(picks, answer, ['a', 'b']).status).toBe('empty');
  expect(soundPreview({ ...picks, verified: false }, answer)).toEqual({ status: 'unavailable', candidates: [] });
});

it.each(['', 'null', 'not json', '{"different":false,"recommendations":{}}',
  JSON.stringify({ different: false, recommendations: [{ id: 'a', reason: 'x'.repeat(241) }] })])('falls back to verified candidates for invalid rankings %s', answer => {
  expect(soundPreview(picks, answer).candidates.map(c => c.variantId)).toEqual(['a', 'b']);
});

it.each([true, false])('exposes only reads and picker tools for audition zh=%s', zh => {
  const tools = agentTools(zh, { auditionOnly: true, listening: true });
  expect(tools[0].inputSchema.properties).toMatchObject({ mode: { enum: ['piece'] } });
  expect(Object.keys(tools[0].inputSchema.properties)).toEqual(['mode', 'view', 'args']);
  const description = (name: string) => tools.find(tool => tool.name === name)?.description;
  expect(description('readSampleDetails')).toContain(zh ? '选音助手' : 'Sound Picker');
  expect(description('returnCandidates')).toContain(zh ? '创作 Agent' : 'Session Agent');
  expect(description('getPickedSamples')).toContain(zh ? '仅创作 Agent' : 'Session Agent only');
  expect(auditionWorkflow(true)[zh ? 'zh' : 'en']).toContain('getPickedSamples');
  expect(materials({ sessionMode: 'audition' }).sessionMode).toBe('audition');
  expect(() => materials({ sessionMode: 'audition', selectedId: 'a' })).toThrow();
});

it('respects an explicit no-match even if the picker found near misses', () => {
  expect(soundPreview(picks, '{"different":false,"recommendations":[]}')).toEqual({ status: 'empty', candidates: [] });
});
