// Exercises the real-prompt eval harness end to end with a scripted model, so
// the harness keeps working without calling a real model.
import { beforeAll, describe, expect, it } from 'vitest';
import type { LLMCaller } from '../src/agent/loop';
import { runRealTurn, systemPromptFor } from '../scripts/eval/real/real-agent';

const CODE = `// house | BPM: 124
setcpm(124/4)
stack(
  /* @layer kick */
  // four on the floor
  s("bd*4"),
  /* @layer bass */
  // root and fifth
  note("<c2 g1>*4").s("sawtooth").lpf(400)
)`;

function scripted(): LLMCaller {
  const steps = [
    { name: 'strudelDocs', arguments: { functions: ['setcpm', 'lpf'] } },
    { name: 'setCode', arguments: { code: CODE, explanation: 'laying the groove' } },
    { name: 'validate', arguments: {} },
    { name: 'commit', arguments: { explanation: 'done', layerNotes: [] } },
  ];
  let index = 0;
  return {
    async chatWithTools() {
      const step = steps[index++];
      return step
        ? { content: null, toolCalls: [{ id: `call-${index}`, name: step.name, arguments: JSON.stringify(step.arguments) }], usage: { inputTokens: 10, outputTokens: 5 } }
        : { content: 'done', toolCalls: [] };
    },
  };
}

describe('real-prompt eval harness', () => {
  beforeAll(async () => {
    const { evalScope } = await import('@strudel/core');
    await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
  });

  it('builds the system prompt of a chosen version', async () => {
    expect(await systemPromptFor('v29', 'zh')).toContain('Strudel 速查表（常驻层）');
    expect(await systemPromptFor('v28', 'en')).toContain('Strudel Cheat Sheet (concise)');
  });

  it('runs the real loop and tools and records tool calls and usage', async () => {
    const result = await runRealTurn({ instruction: '来一段 house', version: 'v29', llm: scripted() });
    expect(result.committed).toBe(true);
    expect(result.code).toContain('/* @layer kick */');
    expect(result.toolCalls).toEqual({ strudelDocs: 1, setCode: 1, validate: 1, commit: 1 });
    expect(result.toolErrors).toEqual([]);
    expect(result.usage).toEqual({ inputTokens: 40, outputTokens: 20, requests: 4 });
  });
});
