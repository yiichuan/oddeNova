import { describeEditTargets } from './score-layout';

/** Code with its whitespace collapsed, for showing the narrator. */
function compactCode(code: string): string {
  return code.replace(/\s+/g, ' ').trim();
}

/**
 * What a layer's code does regardless of layout and comments: comments and the
 * whitespace outside strings dropped, whitespace inside strings collapsed.
 */
function layoutFree(code: string): string {
  return code.replace(/`[^`]*`|"[^"]*"|'[^']*'|\/\/[^\n]*|\/\*[\s\S]*?\*\/|\s+/g,
    part => (/^(?:\s|\/[/*])/.test(part) ? '' : compactCode(part)));
}

/** Layer code with its patterns elided: what is left is how the layer sounds — instrument, level, effects. */
function soundSettings(code: string): string {
  return compactCode(code.replace(/`[^`]*`/g, '`…`'));
}

/** A layer's patterns (the backtick strings), whitespace-insensitive. */
function patternsOf(code: string): string {
  return JSON.stringify((code.match(/`[^`]*`/g) ?? []).map(compactCode));
}

/** Code length handed to the narrator; the same for before and after, so a cut never reads as a change. */
const OPERATION_CODE_CHARS = 1800;

/**
 * What one accepted write did to each layer (or, for a score without layers,
 * each section). Layers are matched by their @layer name when names are
 * unique, so removing a layer does not report its renumbered neighbours.
 *
 * A layer written from the score is described by what it plays: its bars in
 * the readout's terms (only the bars that changed, before → after, for an
 * edit), with the code cut down to its sound settings. Raw pattern code would
 * invite reading its layout — where the lines break — as musical phrasing.
 * Any other layer is compared with whitespace collapsed: unchanged patterns are
 * stated rather than shown, and changed sound settings are listed on their own,
 * so an edit to the end of a long chain is never cut out of view.
 */
export function draftOperations(beforeCode: string, afterCode: string, bars: { before?: Record<string, string[]>; after?: Record<string, string[]> } = {}) {
  const before = describeEditTargets(beforeCode, Infinity);
  const after = describeEditTargets(afterCode, Infinity);
  const useLayers = after.layers.length > 0 || before.layers.length > 0;
  const keyed = (items: typeof after.layers) => {
    const labels = items.map(item => item.label);
    const unique = labels.every(label => label && labels.indexOf(label) === labels.lastIndexOf(label));
    return new Map(items.map(item => [unique ? item.label! : item.id, item]));
  };
  const previous = keyed(useLayers ? before.layers : before.sections);
  const next = keyed(useLayers ? after.layers : after.sections);
  const operations: Record<string, unknown>[] = [];
  for (const [key, item] of previous) {
    if (!next.has(key)) operations.push({ layer: item.label ?? item.id, action: 'removed from draft', before: compactCode(item.preview).slice(0, OPERATION_CODE_CHARS) });
  }
  for (const [key, item] of next) {
    const old = previous.get(key);
    if (old?.preview === item.preview) continue;
    const layer = item.label ?? item.id;
    const played = item.label ? bars.after?.[item.label.toUpperCase()] : undefined;
    const wasPlayed = item.label ? bars.before?.[item.label.toUpperCase()] : undefined;
    if (played && (!old || wasPlayed)) {
      const settings = { before: old && soundSettings(old.preview), after: soundSettings(item.preview) };
      const changedBars = wasPlayed
        ? played.flatMap((content, index) => (content === wasPlayed[index] ? []
          : [`${index + 1}| ${wasPlayed[index] ?? '—'} → ${content}`]))
          .concat(wasPlayed.slice(played.length).map((content, index) => `${played.length + index + 1}| ${content} → —`))
        : undefined;
      operations.push({
        layer, action: old ? 'changed in draft' : 'added to draft',
        ...(old
          ? { changedBars: changedBars!.length ? changedBars : 'none: the notes are as before' }
          : { bars: played.map((content, index) => `${index + 1}| ${content}`) }),
        ...(old && layoutFree(settings.before!) !== layoutFree(settings.after) ? { soundBefore: settings.before, soundAfter: settings.after } : {}),
        ...(!old && { sound: settings.after }),
      });
      continue;
    }
    if (!old) {
      operations.push({ layer, action: 'added to draft', after: compactCode(item.preview).slice(0, OPERATION_CODE_CHARS) });
      continue;
    }
    if (layoutFree(old.preview) === layoutFree(item.preview)) continue;
    const soundBefore = soundSettings(old.preview);
    const soundAfter = soundSettings(item.preview);
    operations.push({
      layer, action: 'changed in draft',
      ...(patternsOf(old.preview) === patternsOf(item.preview)
        ? { patterns: 'unchanged: the notes and rhythms are as before' }
        : {
          before: compactCode(old.preview).slice(0, OPERATION_CODE_CHARS),
          after: compactCode(item.preview).slice(0, OPERATION_CODE_CHARS),
        }),
      ...(layoutFree(soundBefore) !== layoutFree(soundAfter) && { soundBefore, soundAfter }),
    });
  }
  return operations;
}
