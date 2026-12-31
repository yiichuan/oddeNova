import { describe, expect, it } from 'vitest';
import { MINI_LINE_WIDTH, wrapMiniStrings } from '../mini-string-format';

const widest = (code: string) => Math.max(...code.split('\n').map(line => line.length));

describe('wrapMiniStrings', () => {
  it('keeps the author\'s line groups of a multi-line double-quoted string and aligns them inside <…>', () => {
    const code = [
      '  note("<',
      '      bb2 c3 a2 d3',
      '      [bb2@2 f2@2] [c3@2 g2@2]',
      '    >")',
      '    .s("sawtooth"),',
    ].join('\n');
    expect(wrapMiniStrings(code)).toBe([
      '  note(`<bb2 c3 a2 d3',
      '         [bb2@2 f2@2] [c3@2 g2@2]>`)',
      '    .s("sawtooth"),',
    ].join('\n'));
  });

  it('wraps a single line past the width into even lines that stay within it', () => {
    const steps = Array.from({ length: 12 }, (_, i) => `[c${i % 4 + 2}@2 g2@2]`).join(' ');
    const code = `  note("<${steps}>")`;
    const wrapped = wrapMiniStrings(code);
    const lines = wrapped.split('\n');
    expect(lines.length).toBeGreaterThan(1);
    expect(widest(wrapped)).toBeLessThanOrEqual(MINI_LINE_WIDTH);
    expect(lines.slice(1).every(line => line.startsWith(' '.repeat(9) + '['))).toBe(true);
    expect(wrapped.replace(/\s+/g, ' ').trim()).toBe(`note(\`<${steps}>\`)`);
  });

  it('keeps a modifier on the enclosing bracket', () => {
    const steps = Array.from({ length: 30 }, (_, i) => String(i)).join(' ');
    const wrapped = wrapMiniStrings(`n("<${steps}>/2").scale("C:major")`);
    expect(wrapped).toMatch(/^n\(`<0 1 2/);
    expect(wrapped).toMatch(/29>\/2`\)\.scale\("C:major"\)$/);
    expect(widest(wrapped)).toBeLessThanOrEqual(MINI_LINE_WIDTH);
  });

  it('leaves short strings, comments, single quotes and escaped strings alone', () => {
    const long = Array.from({ length: 40 }, () => 'bd').join(' ');
    const code = [
      's("bd*4, ~ sd")',
      `// "${long}"`,
      `samples('${long}')`,
      `s("${long}\\n")`,
    ].join('\n');
    expect(wrapMiniStrings(code)).toBe(code);
  });

  it('leaves multi-line backtick strings as the author wrote them', () => {
    const code = 'note(`<\n  c3 e3\n  g3 b3\n>`)';
    expect(wrapMiniStrings(code)).toBe(code);
  });
});
