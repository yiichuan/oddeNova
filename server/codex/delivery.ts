const key = (value: string) => value.trim().replace(/[。.!！]+$/u, '').replace(/\s+/g, ' ').toLowerCase();
const assistantOffer = /^(?:我(?:可以帮你|来帮你)|要不要我|i (?:can|will)\b|i['’]ll\b|would you like me to\b)|[，,。]\s*我(?:会|可以)/i;

// Only remove a complete, explicitly labelled list already delivered by the
// score tool. Never truncate free-form replies, advice or partial failures.
export function studioDelivery(answer: string, suggestions: string[]) {
  const unique = new Map<string, string>();
  for (const item of suggestions) {
    const id = key(item);
    if (id && !unique.has(id) && !assistantOffer.test(item)) unique.set(id, item);
  }
  const lines = answer.trimEnd().split('\n');
  const heading = lines.findLastIndex(line => /^(?:接下来可以|Next steps)\s*[:：]$/i.test(line.trim()));
  if (heading > 0) {
    const body = lines.slice(0, heading).join('\n').trimEnd();
    const items = lines.slice(heading + 1).map(line => line.trim()).filter(Boolean);
    if (body && items.length && items.every(line => /^[-*•]\s+/.test(line) && unique.has(key(line.slice(1)))))
      answer = body;
  }
  const written = new Set(answer.split(/[\n。！？!]+/u).map(line => key(line.replace(/^\s*[-*•]\s+/u, ''))));
  return { answer, suggestions: [...unique.values()].filter(item => !written.has(key(item))) };
}
