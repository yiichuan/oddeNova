// Section names and one-line notes for the generated arrange() version. One
// model call with no tools: the model only labels sections the script already
// found, so the code — and what it plays — never depends on it. Any failure
// leaves the script's own part1, part2… and factual notes in place.

import type { InstrumentationSection } from './arrangement-sections';
import type { SectionLabel } from '../services/arrange-view';

export const LABEL_TIMEOUT_MS = 8000;

export function sectionLabelPrompt(zh: boolean): string {
  return [
    'Goal: give each section of a Strudel piece a short name and note, so a reader sees the form at a glance.',
    'Knowledge: you receive the track-view code and its sections in order, each with its bars (one cycle is one bar) and the tracks that sound in it. The sections are fixed; you only label them. Each section\'s header will read "name · bars · note · tracks", so the bars and the track list are already shown.',
    `Guidance: names are short lowercase English identifiers that say the section's role in the form (intro, groove, build, drop, breakdown, outro, …). Notes are one line in ${zh ? 'Simplified Chinese, about 12 characters' : 'English, about 6 words'}, saying what the section does in the form (for example ${zh ? '"鼓组进入，推进到主段"' : '"drums enter and push toward the drop"'}), not listing its instruments.`,
    'Constraints: return only JSON of the form {"sections":[{"name":"intro","note":"…"}]}, one entry per section in the same order. Names use letters and digits only, start with a letter, and are unique.',
  ].join('\n');
}

export function sectionLabelInput(code: string, sections: InstrumentationSection[]): string {
  const list = sections.map((section, index) => `${index + 1}. bars ${section.start + 1}–${section.end}: ${section.tracks.join(', ') || 'silence'}`).join('\n');
  return `Sections:\n${list}\n\nCode:\n\`\`\`js\n${code}\n\`\`\``;
}

/** Reads the model's JSON (fenced or not); undefined unless it has one entry per section. */
export function parseSectionLabels(text: string, count: number): SectionLabel[] | undefined {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return undefined;
  try {
    const parsed = JSON.parse(json) as { sections?: unknown };
    if (!Array.isArray(parsed.sections) || parsed.sections.length !== count) return undefined;
    return parsed.sections.map(entry => {
      const { name, note } = (entry ?? {}) as { name?: unknown; note?: unknown };
      return { name: typeof name === 'string' ? name : '', ...(typeof note === 'string' ? { note } : {}) };
    });
  } catch {
    return undefined;
  }
}

/**
 * Asks the active model to label the sections; undefined on any failure or
 * after LABEL_TIMEOUT_MS. `chat` is injected (llm-loader's chatOnce in the app).
 */
export async function labelSections(
  code: string,
  sections: InstrumentationSection[],
  zh: boolean,
  chat: (system: string, user: string) => Promise<string>,
): Promise<SectionLabel[] | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), LABEL_TIMEOUT_MS); });
    const reply = await Promise.race([chat(sectionLabelPrompt(zh), sectionLabelInput(code, sections)), timeout]);
    return typeof reply === 'string' ? parseSectionLabels(reply, sections.length) : undefined;
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
