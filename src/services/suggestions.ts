import { zh } from '../lib/i18n';
import { CANDIDATE_MARKER_MAX_INNER_LENGTH } from '../lib/conversation-sounds';

const STATIC_SUGGESTIONS_ZH = [
  '最近有点失眠，想做一段安静但舒缓的旋律',
  '节奏很快、有点灰暗的电子乐，适合深夜开车',
  '鼓是“咚 哒 咚咚 哒”，按这个感觉',
  '像走在废土上，在荒芜中前进的那种配乐',
  '鼓点碎碎的、停不下来的跳舞音乐',
  '游乐园摩天轮升到最高处，大家突然欢呼起来',
  '一首让人想跟着点头的舞曲，低音一下一下像在呼吸',
  '轻快的周末早晨，阳光照进厨房',
  '想要一种空灵、温柔、被治愈的感觉',
  '从简单的旋律，开始创作',
];

const STATIC_SUGGESTIONS_EN = [
  'I\'ve been having trouble sleeping lately, want something quiet and soothing',
  'Fast, slightly gloomy electronic music for a late-night drive',
  'The drums go "boom tss boom-boom tss," something like that',
  'Like walking through a wasteland, pushing forward through the emptiness',
  'Restless dance music with choppy, skittering drums',
  'The ferris wheel hits the top and everyone suddenly cheers',
  'A dance track that makes you nod along, the bass pulsing like breath',
  'A bright weekend morning, sunlight in the kitchen',
  'I want something ethereal, gentle, healing',
  'Start with a simple melody, build it out from there',
];

export const staticSuggestions = () => zh ? STATIC_SUGGESTIONS_ZH : STATIC_SUGGESTIONS_EN;

export interface StepwiseChoice {
  /** The explanation with its numbered options removed. */
  content: string;
  /** Option copy without its display-only number. */
  options: string[];
}

/** Convert a numbered option's Markdown emphasis to plain display and message text. */
export function stepwiseOptionText(option: string): string {
  return option.replace(/\*\*([^*]+)\*\*/g, '$1');
}

/** Marks the option the agent recommends most; shown on its card, left out of the message it sends. */
const RECOMMENDED_MARK = /\s*(?:（推荐）|\(推荐\)|\(recommended\))\s*$/i;

/** The text a clicked option sends as the user's message. */
export function stepwiseOptionMessage(option: string): string {
  return stepwiseOptionText(option).replace(RECOMMENDED_MARK, '').trim();
}

/**
 * Router ends a reply that offers choices with this line and one `- ` line
 * per option. The block is the contract between Router and the option cards:
 * it is never shown as text.
 */
const OPTIONS_MARKER = '[[options]]';
/** A reply shows at most this many option buttons; extra lines in the block are dropped. */
const MAX_OPTIONS = 3;
const optionsMarkerLine = /^[ \t]*\[\[options\]\][ \t]*$/m;

/** Reads an options block, if the reply has one. */
function parseOptionsBlock(text: string): StepwiseChoice | null {
  const marker = optionsMarkerLine.exec(text);
  if (!marker) return null;
  const options = text.slice(marker.index + marker[0].length).split('\n')
    .map(line => /^\s*(?:[-*•]|\d+[.)、])\s+(.*\S)\s*$/.exec(line)?.[1])
    .filter((option): option is string => Boolean(option))
    .slice(0, MAX_OPTIONS);
  if (options.length === 0) return null;
  return { content: text.slice(0, marker.index).trim(), options };
}

/** The start of a `{note@layer}`, `{钢琴@layer}`, or `{label@sample:id}` tag at the end of a streaming reply. */
const PARTIAL_VOICE_MARKER = new RegExp(`\\{[^{}\\n]{0,${CANDIDATE_MARKER_MAX_INNER_LENGTH}}$`);

/**
 * The part of a streaming reply to show while it arrives: everything before
 * the options block, and not a half-written marker line at the end.
 */
export function visibleReplyText(text: string): string {
  const marker = optionsMarkerLine.exec(text);
  if (marker) return text.slice(0, marker.index).trimEnd();
  const lastLine = text.slice(text.lastIndexOf('\n') + 1).trim();
  const visible = lastLine && OPTIONS_MARKER.startsWith(lastLine) ? text.slice(0, text.lastIndexOf('\n') + 1).trimEnd() : text;
  // A layer tag still arriving (`{B4@pa`) waits until it closes and can become a key.
  return visible.replace(PARTIAL_VOICE_MARKER, '');
}

const numberedOption = /^[ \t]{0,3}(\d+)(?:[.)][ \t]+|[、．][ \t]*)(\S.*?)\s*$/;
const chooseInChinese = /^(?:(?:请(?:你)?|你(?:先|来|可以|可)?|先|可以)\s*)?(?:(?:从中)?选(?:择)?\s*(?:一个|一项|一种|一条|一版|其一|其中|你(?:想|喜欢|偏好))|(?:回复|回|输入|发)\s*(?:一个|对应的|选项的)?\s*(?:序号|编号|数字|选项)|告诉我\s*(?:你的选择|你选|你想选))/;
const chooseInEnglish = /^(?:(?:please|you can|go ahead and)\s+)?(?:(?:pick|choose|select)\s+(?:one|an option|a direction|your (?:favorite|preferred))\b|(?:reply|respond) with\s+(?:a|the|your)\s+(?:number|choice|option)\b)/i;

function asksToChoose(text: string) {
  const line = text.trim();
  if (chooseInChinese.test(line) || chooseInEnglish.test(line)) return true;
  if (!/[?？]$/.test(line)) return false;
  const chineseChoice = /(?:哪(?:个|一?(?:种|项|条|版|套))|还是|第几项)/.test(line)
    && /(?:想|希望|喜欢|偏好|愿意|你要|你选|你更|要不要)/.test(line);
  const englishChoice = /\bwhich\b/i.test(line)
    && /\b(?:would you|do you (?:want|prefer|choose)|should (?:we|I)|pick|choose)\b/i.test(line);
  return chineseChoice || englishChoice;
}

/**
 * Options come from the reply's options block. Older replies carry them as a
 * numbered list instead, parsed only when the surrounding text asks the reader
 * to choose; instructions and numbered summaries stay ordinary Markdown.
 */
export function parseStepwiseChoice(explanation: string): StepwiseChoice | null {
  const block = parseOptionsBlock(explanation);
  if (block) return block;
  // Replies written before the options block existed: recognise a numbered checkpoint.
  if (parseNextSteps(explanation).length > 0) return null;

  const lines = explanation.split('\n');
  for (let start = 0; start < lines.length; start += 1) {
    if (numberedOption.exec(lines[start])?.[1] !== '1') continue;

    const options: string[] = [];
    let end = start;
    let consecutive = true;
    while (end < lines.length) {
      const match = numberedOption.exec(lines[end]);
      if (!match) break;
      if (Number(match[1]) !== options.length + 1) consecutive = false;
      options.push(match[2]);
      end += 1;
      // Markdown can put an empty line between list items.
      let next = end;
      while (next < lines.length && !lines[next].trim()) next += 1;
      if (next < lines.length && numberedOption.test(lines[next])) end = next;
    }

    const leadIn = lines.slice(0, start).filter((line) => line.trim().length > 0);
    const invitation = lines.slice(end).filter((line) => line.trim().length > 0);
    const asksAfter = asksToChoose(invitation[0] ?? '');
    const asksBefore = asksToChoose(leadIn.at(-1) ?? '')
      && start > 0 && !lines[start - 1].trim() && invitation.length === 0;
    if (
      options.length >= 2
      && options.length <= 4
      && consecutive
      && (asksAfter || asksBefore)
    ) {
      const beforeOptions = lines.slice(0, start).join('\n').trim();
      const afterOptions = lines.slice(end).join('\n').trim();
      return {
        content: [beforeOptions, afterOptions].filter(Boolean).join('\n\n'),
        options,
      };
    }
  }

  return null;
}

/** Recognize a complete numbered checkpoint, excluding ordinary numbered lists. */
export function isStepwiseChoice(explanation: string): boolean {
  return parseStepwiseChoice(explanation) !== null;
}

/**
 * Extract next-step suggestion lines from a commit explanation.
 * Supports both Chinese ("接下来可以：") and English ("Next steps:") formats.
 * Returns an empty array if neither section is found.
 *
 * The agent's commit prompt already produces the executable options here (five
 * by default), so these lines are the sole source of dynamic suggestion chips —
 * there is no separate LLM call to generate them.
 */
export function parseNextSteps(explanation: string): string[] {
  const match =
    explanation.match(/接下来可以[：:][\s\S]*$/) ??
    explanation.match(/Next steps[：:]\s*[\s\S]*$/i);
  if (!match) return [];
  return match[0]
    .split('\n')
    .filter((l) => /^\s*-\s/.test(l))
    .map((l) => l.replace(/^\s*-\s*/, '').trim())
    .filter(Boolean);
}

/** Writes commit suggestions as a "next steps" section, the form parseNextSteps reads back as chips. */
export function appendNextSteps(explanation: string, suggestions: string[]): string {
  const items = suggestions.map(stepwiseOptionMessage).filter(Boolean);
  if (items.length === 0) return explanation;
  return `${explanation.trim()}\n\n${zh ? '接下来可以：' : 'Next steps:'}\n${items.map(item => `- ${item}`).join('\n')}`;
}

/**
 * Strip the trailing "next steps" section so it isn't duplicated in chat
 * history. The marker phrase is reserved by the commit prompt, so it is
 * stripped wherever it appears — even when the model ignores the required
 * blank line and glues it onto the summary paragraph.
 */
export function stripNextSteps(explanation: string): string {
  return explanation
    .replace(/\s*(?:接下来可以|Next steps)[：:][\s\S]*$/i, '')
    .trim();
}
