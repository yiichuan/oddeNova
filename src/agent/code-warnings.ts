// Static checks for Strudel code that runs without errors but sounds wrong
// (plan §4.4). These are warnings, not failures: validate still passes, and
// each warning names the strudelDocs entry that explains the fix.

import { analyzeScore, trackExpressions } from './score-model';
import { NO_EFFECT } from './knowledge/annotations';

export type CodeWarning =
  | { kind: 'scale-spaces'; track: string; value: string }
  | { kind: 'add-number'; track: string }
  | { kind: 'n-without-pitch'; track: string }
  | { kind: 'set-without-voicing'; track: string }
  | { kind: 'no-effect'; track: string; control: string }
  | { kind: 'orbit-conflict'; orbit: string; control: string; tracks: string[] };

const NOTE_NAME = /^[a-gA-G][#bs]*-?\d*$/;

// Orbit-wide settings: one reverb and one delay per orbit.
const SHARED: Record<string, string> = {
  roomsize: 'roomsize', size: 'roomsize', sz: 'roomsize', rsize: 'roomsize',
  roomfade: 'roomfade', rfade: 'roomfade', roomlp: 'roomlp', rlp: 'roomlp', roomdim: 'roomdim', rdim: 'roomdim',
  delaytime: 'delaytime', delayt: 'delaytime', dt: 'delaytime',
  delayfeedback: 'delayfeedback', delayfb: 'delayfeedback', dfb: 'delayfeedback',
  delaysync: 'delaysync', delays: 'delaysync', ds: 'delaysync',
};

/** Code with string and comment contents blanked, so regexes only see code. */
function maskStrings(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,
    match => match[0] === '/' ? ' '.repeat(match.length) : match[0] + ' '.repeat(match.length - 2) + match[0]);
}

/** The method chain after a root call such as `note(...)`, or undefined when the text does not start with one. */
function afterRootCall(masked: string, root: RegExp): string | undefined {
  const match = masked.match(root);
  if (!match) return undefined;
  let depth = 1;
  for (let index = match[0].length; index < masked.length; index++) {
    const char = masked[index];
    if (char === '(') depth++;
    else if (char === ')' && --depth === 0) return masked.slice(index + 1);
  }
  return undefined;
}

function scaleWarnings(track: string, text: string): CodeWarning[] {
  const warnings: CodeWarning[] = [];
  for (const match of text.matchAll(/\.scale\(\s*(["`])([^"`]*)\1/g)) {
    const tokens = match[2].replace(/[<>[\]{}|,]/g, ' ').split(/\s+/).filter(Boolean)
      .map(token => token.replace(/[@!*/?].*$/, ''));
    if (tokens.some(token => !token.includes(':') && !NOTE_NAME.test(token) && !/^[~-]$/.test(token))) {
      warnings.push({ kind: 'scale-spaces', track, value: match[2] });
    }
  }
  return warnings;
}

function sharedSettings(text: string): { orbit: string; settings: Map<string, string> } {
  const masked = maskStrings(text);
  const orbit = text.match(/\.(?:orbit|o)\(\s*["'`]?(\d+)/)?.[1] ?? '1';
  const settings = new Map<string, string>();
  for (const match of masked.matchAll(/\.([a-zA-Z]+)\(/g)) {
    const control = SHARED[match[1]];
    const start = match.index + match[0].length;
    const close = text.indexOf(')', start);
    if (close < 0) continue;
    const arg = text.slice(start, close).trim();
    if (control) settings.set(control, arg);
    // `room("level:size")` and `delay("level:time:feedback")` set the shared parts too.
    const parts = arg.replace(/^["'`]|["'`]$/g, '').split(':');
    if (match[1] === 'room' && parts.length > 1) settings.set('roomsize', parts[1]);
    if (match[1] === 'delay' && parts.length > 1) settings.set('delaytime', parts[1]);
    if (match[1] === 'delay' && parts.length > 2) settings.set('delayfeedback', parts[2]);
  }
  return { orbit, settings };
}

export function findCodeWarnings(code: string): CodeWarning[] {
  const model = analyzeScore(code);
  const parts = model.shape === 'tracks' || model.shape === 'sections'
    ? trackExpressions(model).map(({ name, expression }) => ({ name, text: code.slice(expression.start, expression.end) }))
    : [{ name: 'main', text: code }];
  const warnings: CodeWarning[] = [];
  const seen = new Set<string>();
  const push = (warning: CodeWarning) => {
    const key = JSON.stringify(warning);
    if (!seen.has(key)) { seen.add(key); warnings.push(warning); }
  };

  for (const { name, text } of parts) {
    const masked = maskStrings(text);
    scaleWarnings(name, text).forEach(push);
    // A bare number or string added to a note()/n() chain is ignored.
    const chain = afterRootCall(masked, /^\s*(?:note|n)\s*\(/);
    if (chain !== undefined && /\.\s*add\s*\(\s*(?:-?[\d.]|["'`])/.test(chain)) push({ kind: 'add-number', track: name });
    const startsWithN = /^\s*n\s*\(/.test(text);
    if (startsWithN && !/\.\s*(?:scale|voicing|chord)\s*\(/.test(masked)) {
      const usesSet = /\.\s*set\s*\(/.test(masked);
      push(usesSet ? { kind: 'set-without-voicing', track: name } : { kind: 'n-without-pitch', track: name });
    } else if (/\.\s*set\s*\(\s*chords?\b/.test(masked) && !/\.\s*voicing\s*\(/.test(masked)) {
      push({ kind: 'set-without-voicing', track: name });
    }
    for (const match of masked.matchAll(/\.\s*([a-zA-Z]+)\s*\(/g)) {
      if (NO_EFFECT.has(match[1])) push({ kind: 'no-effect', track: name, control: match[1] });
    }
  }

  // Orbit-wide reverb/delay settings that disagree between tracks.
  if (parts.length > 1) {
    const byOrbit = new Map<string, Map<string, Map<string, string>>>();
    for (const { name, text } of parts) {
      const { orbit, settings } = sharedSettings(text);
      for (const [control, value] of settings) {
        const controls = byOrbit.get(orbit) ?? new Map<string, Map<string, string>>();
        byOrbit.set(orbit, controls);
        const values = controls.get(control) ?? new Map<string, string>();
        controls.set(control, values);
        values.set(name, value);
      }
    }
    for (const [orbit, controls] of byOrbit) {
      for (const [control, values] of controls) {
        if (new Set(values.values()).size > 1) push({ kind: 'orbit-conflict', orbit, control, tracks: [...values.keys()] });
      }
    }
  }
  return warnings;
}

export function describeCodeWarning(warning: CodeWarning, zh: boolean): string {
  switch (warning.kind) {
    case 'scale-spaces':
      return zh
        ? `@layer ${warning.track}: scale("${warning.value}") 含空格，双引号里会被拆成多步模式、音不对；多词类型用冒号连接，如 C4:minor:pentatonic（strudelDocs: scale）。`
        : `@layer ${warning.track}: scale("${warning.value}") contains spaces, which split into a multi-step pattern with wrong notes; join with colons, e.g. C4:minor:pentatonic (strudelDocs: scale).`;
    case 'add-number':
      return zh
        ? `@layer ${warning.track}: 对 note/n 模式 .add(数字) 不起作用；写 .add(note(7))，或在包成控制前运算（strudelDocs: add）。`
        : `@layer ${warning.track}: .add(number) on a note/n pattern is ignored; use .add(note(7)) or compute before wrapping (strudelDocs: add).`;
    case 'n-without-pitch':
      return zh
        ? `@layer ${warning.track}: n() 后没有 .scale() 或 .voicing()，对音高乐器而言没有音高（对采样它只是编号）（strudelDocs: n）。`
        : `@layer ${warning.track}: n() has no .scale() or .voicing(), so a pitched instrument gets no pitch (for samples it is only an index) (strudelDocs: n).`;
    case 'set-without-voicing':
      return zh
        ? `@layer ${warning.track}: n(...).set(chords) 后面没有 .voicing()，事件里没有音高（strudelDocs: voicing）。`
        : `@layer ${warning.track}: n(...).set(chords) is not followed by .voicing(), so events carry no pitch (strudelDocs: voicing).`;
    case 'no-effect':
      return zh
        ? `@layer ${warning.track}: .${warning.control}() 在浏览器引擎 superdough 里没有效果。`
        : `@layer ${warning.track}: .${warning.control}() has no effect in the browser engine (superdough).`;
    case 'orbit-conflict':
      return zh
        ? `orbit ${warning.orbit} 上的 ${warning.tracks.join(', ')} 给 ${warning.control} 写了不同的值；每个 orbit 只有一台混响和一台延迟，后写的会覆盖前面的。需要不同空间感的轨道放到不同 .orbit(n)（strudelDocs: orbit）。`
        : `${warning.tracks.join(', ')} set different ${warning.control} values on orbit ${warning.orbit}; each orbit has one reverb and one delay, so they override each other. Put tracks that need different spaces on different .orbit(n) (strudelDocs: orbit).`;
  }
}
