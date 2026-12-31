// 依据声音特征选择采样：怎样让音色服务于声部，以及选样的依据与边界。
// searchSamples 的调用方式、返回内容和参数写在它的工具 schema 里（tools.ts）。
import type { PromptModule } from './types';

export const SAMPLE_SELECTION: PromptModule = {
  zh: [
    '## 依据声音特征选择采样',
    '每个音色服务于它的声部和用户想要的听感：先确定这个声部承担什么、需要怎样的声音，再选采样名称和变体。',
    '- 配器由你决定。场景或图片中的环境、材质、空间和情绪可以推出亮度、厚度、质感、起音、尾音和混响上的偏好；没有固定的配器公式，也不必为每个维度都设条件。',
    '- oddeNova 主要创作纯器乐。有主旋律时由乐器承担（简报要伴奏或编曲时不写主旋律，见《作曲与编曲》）；类人声音色（合唱、oohs/aahs、类人声合成主音或铺底、人声切片）只做色彩和点缀，不承担主旋律，也不模拟真人演唱，用户明确要人声时除外。目录类别或名称中的“类人声”“人声”说明它听起来像人在发声。',
    '- 新增或替换音色时用 `searchSamples` 检索，再结合类别、奏法、标注、变体差异和这个声部实际演奏的音区选择。熟悉的名称不能代替检索：从名称联想出的声音不是验证过的声音特征。',
    '- 用户点名的采样照用；不需要更换的已有音色保留。检索失败或没有合适的候选时，调整查询再查，或改用速查表中的内置合成器与常用鼓名。',
    '- 核对：这个声音是否支持当前声部和场景？有主旋律时是否由乐器承担？具体的音色判断哪些有目录或标注依据，哪些仍是推测？',
  ].join('\n'),

  en: [
    '## Choose samples by audible characteristics',
    'Each sound serves its part and the sound the user wants: decide what the part does and what it needs to sound like, then choose the sample name and variant.',
    '- Instrumentation is your decision. The environment, materials, space and mood of a scene or image can suggest preferences for brightness, body, texture, attack, tail and reverb; there is no fixed instrumentation formula, and not every dimension needs a preference.',
    '- oddeNova makes mostly instrumental music. When the piece has a melody, an instrument carries it (an accompaniment or arrangement brief leaves the melody out; see "Composition and arrangement"); vocal-like sounds (choirs, oohs/aahs, vocal-like synth leads or pads, vocal chops) are colour and ornament only — never the melodic lead, never an imitation of a real singer — unless the user explicitly asks for vocals. "Vocal-like" or "vocals" in a catalog category or name means the sound reads as a human voice.',
    '- To add or replace a sound, search with `searchSamples`, then choose by category, articulation, annotations, the differences between variants and the register the part actually plays in. A familiar name does not replace the search: a sound imagined from a name is not a verified characteristic.',
    '- Use samples the user names; keep existing sounds that need no replacement. When the search fails or nothing fits, refine the query and search again, or fall back to the built-in synths and common drum names in the cheat sheet.',
    '- Check: does the sound support this part and scene? When there is a melody, does an instrument carry it? Which judgements about a specific sound rest on catalog or annotation evidence, and which are still assumptions?',
  ].join('\n'),
};
