import { describe, expect, it, vi } from 'vitest';
import { labelSections, parseSectionLabels } from '../arrange-labels';

const sections = [
  { start: 0, end: 4, tracks: ['drums'] },
  { start: 4, end: 12, tracks: ['drums', 'bass'] },
];

describe('section labels', () => {
  it('reads fenced or bare JSON with one entry per section', () => {
    const reply = '```json\n{"sections":[{"name":"intro","note":"鼓先进"},{"name":"groove","note":"贝斯加入"}]}\n```';
    expect(parseSectionLabels(reply, 2)).toEqual([{ name: 'intro', note: '鼓先进' }, { name: 'groove', note: '贝斯加入' }]);
    expect(parseSectionLabels('{"sections":[{"name":"intro"}]}', 2)).toBeUndefined();
    expect(parseSectionLabels('no json here', 2)).toBeUndefined();
  });

  it('falls back to nothing when the model fails or is too slow', async () => {
    expect(await labelSections('code', sections, true, async () => { throw new Error('no key'); })).toBeUndefined();
    vi.useFakeTimers();
    const pending = labelSections('code', sections, true, () => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(8000);
    expect(await pending).toBeUndefined();
    vi.useRealTimers();
  });

  it('sends the sections and code to the model', async () => {
    const chat = vi.fn(async (_system: string, _user: string) => '{"sections":[{"name":"a"},{"name":"b"}]}');
    expect(await labelSections('s("bd")', sections, false, chat)).toEqual([{ name: 'a' }, { name: 'b' }]);
    expect(chat.mock.calls[0][1]).toContain('2. bars 5–12: drums, bass');
  });
});
