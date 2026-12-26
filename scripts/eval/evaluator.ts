import { parseScore } from '../../src/agent/parser.js';
import type { RuleScore } from './types.js';

/** Maximum rule score: syntax 20 plus ten rules of 10. */
export const RULE_SCORE_MAX = 120;

/**
 * Numbers passed to `.method(...)`: a bare number, or the numbers inside a
 * quoted value or pattern. With `part`, only that `:`-separated part of each
 * value is read (`"300:4"` → 300 for part 0). Calls with signals or variables yield none.
 */
function methodNumbers(source: string, method: string, part?: number): number[] {
  const numbers: number[] = [];
  for (const match of source.matchAll(new RegExp(`\\.${method}\\s*\\(\\s*(-?\\d*\\.?\\d+|["'\`][^"'\`]*["'\`])\\s*\\)`, 'g'))) {
    const arg = match[1].replace(/^["'`]|["'`]$/g, '');
    const values = arg.split(/[\s<>[\]{},|~]+/).filter(Boolean)
      .map(value => (part === undefined ? value : value.split(':')[part] ?? '').replace(/[@!*/?].*$/, ''));
    for (const value of values) {
      if (/^-?\d*\.?\d+$/.test(value)) numbers.push(parseFloat(value));
    }
  }
  return numbers;
}

export function scoreRules(code: string, prompts?: string[]): RuleScore {
  const breakdown: RuleScore['breakdown'] = {};
  let total = 0;

  // 1. syntax (20pt)
  let syntaxPass = false;
  try {
    new Function(code.replace(/\._scope\(\)/g, ''));
    syntaxPass = true;
  } catch {
    syntaxPass = false;
  }
  breakdown['syntax'] = { pass: syntaxPass, score: syntaxPass ? 20 : 0 };
  total += breakdown['syntax'].score;

  // 语法错误时，级联失败所有后续检查
  if (!syntaxPass) {
    for (const key of ['hasMusic', 'bpmAccuracy', 'layerCount', 'bassLpf', 'padRoom', 'hhGain', 'breathingSpace', 'noTidalOnly', 'noSetcpsInLayers', 'signalModulation', 'rhythmicVariety']) {
      breakdown[key] = { pass: false, score: 0, detail: '语法错误，跳过' };
    }
    return { total: 0, breakdown };
  }

  const parsed = parseScore(code);
  const layers = parsed.layers;

  // 1.5 hasMusic gate（0pt，级联门）
  const hasMusicPass = layers.length > 0;
  breakdown['hasMusic'] = {
    pass: hasMusicPass,
    score: 0,
    detail: hasMusicPass ? undefined : '无实际音乐层（silence），后续规则全部跳过',
  };
  if (!hasMusicPass) {
    for (const key of ['bpmAccuracy', 'layerCount', 'bassLpf', 'padRoom', 'hhGain', 'breathingSpace', 'noTidalOnly', 'noSetcpsInLayers', 'signalModulation', 'rhythmicVariety']) {
      breakdown[key] = { pass: false, score: 0, detail: '无音乐层，跳过' };
    }
    return { total, breakdown };
  }

  // 2. bpmAccuracy (10pt) — replaces hasBpm
  // Extract target BPM from any prompt using regex (handles "120 BPM" or "BPM 120")
  const bpmFromPrompts = (() => {
    if (!prompts || prompts.length === 0) return null;
    for (let i = prompts.length - 1; i >= 0; i--) {
      const m = prompts[i].match(/(\d+)\s*BPM|BPM\s*(\d+)/i);
      if (m) return parseInt(m[1] ?? m[2], 10);
    }
    return null;
  })();
  // setcps or setcpm, arithmetic included (parseScore reads both).
  const tempoBpm = parseScore(code).bpm;
  const setcpsMatch = tempoBpm === null ? null : [String(tempoBpm), String(tempoBpm / 240)];
  let bpmAccuracyPass: boolean;
  let bpmAccuracyDetail: string | undefined;
  if (bpmFromPrompts === null) {
    // No target BPM specified: fall back to "setcps exists" check
    bpmAccuracyPass = setcpsMatch !== null;
    bpmAccuracyDetail = bpmAccuracyPass ? undefined : '未设置 setcps';
  } else if (!setcpsMatch) {
    bpmAccuracyPass = false;
    bpmAccuracyDetail = `期望 ${bpmFromPrompts} BPM，但代码中无 setcps`;
  } else {
    const actualBpm = Math.round(parseFloat(setcpsMatch[1]) * 240);
    bpmAccuracyPass = Math.abs(actualBpm - bpmFromPrompts) <= 5;
    bpmAccuracyDetail = bpmAccuracyPass
      ? undefined
      : `期望 ${bpmFromPrompts} BPM，实际 ${actualBpm} BPM`;
  }
  breakdown['bpmAccuracy'] = { pass: bpmAccuracyPass, score: bpmAccuracyPass ? 10 : 0, detail: bpmAccuracyDetail };
  total += breakdown['bpmAccuracy'].score;

  // 3. layerCount (10pt)
  const layerCountPass = layers.length >= 2;
  breakdown['layerCount'] = { pass: layerCountPass, score: layerCountPass ? 10 : 0 };
  total += breakdown['layerCount'].score;

  // 4. bassLpf (10pt)
  const bassLayer = layers.find((l) => /bass/i.test(l.name));
  if (!bassLayer) {
    breakdown['bassLpf'] = { pass: false, score: 0, detail: '无 bass 层，跳过' };
  } else {
    // `.lpf(300)`, `.lpf("300:4")` and `.lpf("<250 400>")` all count; every cutoff must be ≤ 500.
    const cutoffs = methodNumbers(bassLayer.source, 'lpf', 0);
    const bassLpfPass = cutoffs.length > 0 && Math.max(...cutoffs) <= 500;
    breakdown['bassLpf'] = { pass: bassLpfPass, score: bassLpfPass ? 10 : 0 };
  }
  total += breakdown['bassLpf'].score;

  // 5. padRoom (10pt)
  const padLayer = layers.find((l) => /pad|atmo|atmosphere|chord/i.test(l.name));
  if (!padLayer) {
    breakdown['padRoom'] = { pass: false, score: 0, detail: '无 pad 层，跳过' };
  } else {
    const padRoomPass = /\.room\s*\(/.test(padLayer.source) || /\.delay\s*\(/.test(padLayer.source);
    breakdown['padRoom'] = { pass: padRoomPass, score: padRoomPass ? 10 : 0 };
  }
  total += breakdown['padRoom'].score;

  // 6. hhGain (10pt)
  const hhLayer = layers.find((l) => /^(hh|fx|hihat)/i.test(l.name));
  if (!hhLayer) {
    // 无 hh 层默认通过
    breakdown['hhGain'] = { pass: true, score: 10, detail: '无 hh 层，默认通过' };
  } else {
    const gains = methodNumbers(hhLayer.source, 'gain');
    const hhGainPass = gains.length > 0 && Math.max(...gains) <= 0.5;
    breakdown['hhGain'] = { pass: hhGainPass, score: hhGainPass ? 10 : 0 };
  }
  total += breakdown['hhGain'].score;

  // 7. breathingSpace (10pt)
  let breathingPass: boolean;
  if (layers.length >= 4) {
    breathingPass = layers.some((l) =>
      /\.mask\s*\(|\.struct\s*\(|\.sometimes\s*\(|\.rarely\s*\(|\.often\s*\(/.test(l.source)
    );
  } else {
    breathingPass = true;
  }
  breakdown['breathingSpace'] = { pass: breathingPass, score: breathingPass ? 10 : 0 };
  total += breakdown['breathingSpace'].score;

  // 8. noTidalOnly (10pt)
  // sometimesBy / someCyclesBy / within exist in Strudel 1.2.6; `by` and whenmod do not.
  const tidalOnlyRe = /(?:^|[^\w$.])by\s*\(|\.(?:byDefault|whenmod)\s*\(/;
  const noTidalOnlyPass = !tidalOnlyRe.test(code);
  breakdown['noTidalOnly'] = { pass: noTidalOnlyPass, score: noTidalOnlyPass ? 10 : 0 };
  total += breakdown['noTidalOnly'].score;

  // 9. noSetcpsInLayers (10pt)
  const noSetcpsInLayersPass = !layers.some((l) => l.source.includes('setcps('));
  breakdown['noSetcpsInLayers'] = { pass: noSetcpsInLayersPass, score: noSetcpsInLayersPass ? 10 : 0 };
  total += breakdown['noSetcpsInLayers'].score;

  // 10. signalModulation (10pt)
  const signalModRe = /sine\.range\s*\(|cosine\.range\s*\(|perlin\.range\s*\(|rand\.range\s*\(|\.fm\s*\(sine|\.fm\s*\(perlin/;
  const signalModPass = signalModRe.test(code);
  breakdown['signalModulation'] = { pass: signalModPass, score: signalModPass ? 10 : 0, detail: signalModPass ? undefined : '无信号调制（sine/perlin/rand .range）— 音乐缺乏有机感' };
  total += breakdown['signalModulation'].score;

  // 11. rhythmicVariety (10pt)
  const rhythmicPass = /\(\d+,\d+\)/.test(code) || /\.struct\s*\(/.test(code) || /\.swing\s*\(/.test(code) || /\.late\s*\(/.test(code);
  breakdown['rhythmicVariety'] = { pass: rhythmicPass, score: rhythmicPass ? 10 : 0, detail: rhythmicPass ? undefined : '无节奏多样性（无 euclidean、struct、swing、late）— 节奏机械' };
  total += breakdown['rhythmicVariety'].score;

  return { total, breakdown };
}
