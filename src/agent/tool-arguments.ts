// Parses the raw JSON arguments a model sent with a tool call. Models now and
// then close the object and keep going (a duplicated key, a stray `}`); when
// the first complete object already holds the call, it is used and the
// trailing text is reported instead of failing the whole round.

export type ParsedToolArguments =
  | { ok: true; args: Record<string, unknown>; ignoredTail?: string }
  | { ok: false; error: string };

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** End index (exclusive) of the first balanced `{…}` starting at `start`, or -1. */
function firstObjectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/** The raw text around the position a JSON error names, so the model can see what broke. */
function excerptAt(raw: string, message: string): string {
  const match = /position (\d+)/.exec(message);
  if (!match) return ` Ends with: ${raw.length > 80 ? '…' : ''}${raw.slice(-80)}⟨end⟩`;
  const position = Number(match[1]);
  const from = Math.max(0, position - 60);
  return ` Near: ${from > 0 ? '…' : ''}${raw.slice(from, position)}⟨here⟩${raw.slice(position, position + 60)}`;
}

export function parseToolArguments(raw: string | undefined): ParsedToolArguments {
  if (!raw?.trim()) return { ok: true, args: {} };
  try {
    return { ok: true, args: asObject(JSON.parse(raw)) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const start = raw.indexOf('{');
    const end = start === -1 ? -1 : firstObjectEnd(raw, start);
    if (end !== -1 && !raw.slice(0, start).trim()) {
      try {
        const args = asObject(JSON.parse(raw.slice(start, end)));
        return { ok: true, args, ignoredTail: raw.slice(end).trim() };
      } catch {
        // fall through to the original error
      }
    }
    return { ok: false, error: `Failed to parse arguments JSON: ${message}.${excerptAt(raw, message)}` };
  }
}

/** Shown to the model with the result when trailing text was dropped from its arguments. */
export function ignoredTailNotice(tail: string): string {
  const shown = tail.length > 120 ? tail.slice(0, 120) + '…' : tail;
  return `The arguments JSON had extra text after the complete object; it was ignored: ${shown}`;
}
