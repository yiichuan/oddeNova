// A request's verbs and connecting words carry more language information
// than a track title, a genre or a list of instruments.
const englishCues = /\b(?:please|can|could|would|you|i|my|me|the|a|an|with|like|for|to|of|this|that|make|create|write|add|remove|change|play|arrange|generate|use|turn|more|less)\b/gi;
const chineseCues = /请|帮|我|你|把|给|让|的|想|要|用|来|做|写|加|改|调|一下|一点|点|一首|这首|可以|能否|不要|换成|生成|创作|编曲/g;

export function replyLanguage(text: string, fallback: 'zh' | 'en'): 'zh' | 'en' {
  const plain = text.replace(/https?:\/\/[^\s，。！？]+/gi, ' ');
  const instruction = plain.replace(/《[^》]*》|“[^”]*”|「[^」]*」|"[^"]*"|`[^`]*`/gu, ' ');
  // Quoted text can itself be the entire message.
  const words = /[a-z\p{Script=Han}]/iu.test(instruction) ? instruction : plain;
  const han = words.match(/\p{Script=Han}/gu)?.length ?? 0;
  const english = words.match(/[a-z]+(?:['’-][a-z]+)*/gi)?.length ?? 0;
  if (!han) return english ? 'en' : fallback;
  if (!english) return 'zh';

  // Compare English words to roughly two-character Chinese words. Give
  // grammatical cues and a leading request extra weight over borrowed terms.
  const zhRequest = /^\s*(?:请|帮我|给我|加点|来点|我想|我要)/.test(words);
  const enRequest = /^\s*(?:please|can you|could you|i want|i need)\b/i.test(words);
  const zhScore = han / 2 + 2 * (words.match(chineseCues)?.length ?? 0) + (zhRequest ? 3 : 0);
  const enScore = english + 2 * (words.match(englishCues)?.length ?? 0) + (enRequest ? 3 : 0);
  if (zhScore === enScore) return fallback;
  return zhScore > enScore ? 'zh' : 'en';
}
