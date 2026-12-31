import { describe, expect, it, vi } from 'vitest';

vi.mock('../../services/strudel', () => ({
  validateCodeRuntime: vi.fn().mockReturnValue({ ok: true }),
  validateCodeTranspiler: vi.fn().mockReturnValue({ ok: true }),
  normalizeCode: vi.fn((code: string) => code),
  inspectTracks: vi.fn().mockResolvedValue([]),
}));

import { dispatchToolCall } from '../executor';
import { parseToolArguments } from '../tool-arguments';
import type { ToolContext } from '../tools';

const makeCtx = (code: string): ToolContext => ({ state: { code, finalCode: null } });

describe('parseToolArguments', () => {
  it('parses well-formed and empty arguments', () => {
    expect(parseToolArguments('{"a":1}')).toEqual({ ok: true, args: { a: 1 } });
    expect(parseToolArguments('')).toEqual({ ok: true, args: {} });
    expect(parseToolArguments('[1]')).toEqual({ ok: true, args: {} });
  });

  it('keeps the first complete object when the model kept writing after closing it', () => {
    const raw = '{"abc": "K:C\\nC8 |] {x}", "explanation": "写谱"}, "explanation": "重复"}';
    expect(parseToolArguments(raw)).toEqual({
      ok: true,
      args: { abc: 'K:C\nC8 |] {x}', explanation: '写谱' },
      ignoredTail: ', "explanation": "重复"}',
    });
  });

  it('fails with the text around the error when no complete object can be recovered', () => {
    expect(parseToolArguments('{"abc": "K:C" "explanation": "x"}'))
      .toEqual({ ok: false, error: expect.stringMatching(/^Failed to parse arguments JSON: .*Near: \{"abc": "K:C" ⟨here⟩"explanation"/) });
    expect(parseToolArguments('{"abc": "K:C", "explanation": '))
      .toEqual({ ok: false, error: expect.stringMatching(/Ends with: \{"abc": "K:C", "explanation": ⟨end⟩$/) });
  });
});

describe('dispatchToolCall with recovered arguments', () => {
  it('runs the tool and tells the model the trailing text was ignored', async () => {
    const outcome = await dispatchToolCall(
      { id: 'c1', name: 'writeScore', arguments: '{"abc": "K:C\\nV:a\\nC8 |]", "explanation": "x"}, "explanation": "y"}' },
      makeCtx(''),
    );
    expect(outcome.result).toMatchObject({ ok: true, notice: expect.stringMatching(/extra text .* ignored: , "explanation": "y"}/) });
  });
});
