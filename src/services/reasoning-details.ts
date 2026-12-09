// OpenRouter's reasoning, as it streams: `delta.reasoning` carries the text to
// show, `delta.reasoning_details` the pieces to send back. A model that thinks
// across tool calls (Claude, Gemini, Kimi...) needs every piece back, signed and
// encrypted ones included, on its assistant message in the next round, or it
// loses its reasoning or rejects the request. Pieces arrive split across chunks
// and are put back together by their index: text and summaries are appended,
// the other fields (signature, data, id, format) are taken as they come.

export type ReasoningDetail = Record<string, unknown> & { type?: string; index?: number };

export function mergeReasoningDetails(into: ReasoningDetail[], pieces: unknown): void {
  if (!Array.isArray(pieces)) return;
  for (const piece of pieces) {
    if (!piece || typeof piece !== 'object') continue;
    const detail = piece as ReasoningDetail;
    const index = typeof detail.index === 'number' ? detail.index : into.length;
    const existing = into.find(item => item.index === index && item.type === detail.type);
    if (!existing) {
      into.push({ ...detail, index });
      continue;
    }
    for (const [key, value] of Object.entries(detail)) {
      if ((key === 'text' || key === 'summary') && typeof value === 'string') {
        existing[key] = `${typeof existing[key] === 'string' ? existing[key] : ''}${value}`;
      } else if (value !== undefined && value !== null) {
        existing[key] = value;
      }
    }
  }
}
