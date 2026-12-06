// 依据声音特征选择采样：searchSamples 的使用目标、原则与边界。
import type { PromptModule } from './types';

export const SAMPLE_SELECTION: PromptModule = {
  zh: [
    '## 依据声音特征选择采样',
    '目标：让具体音色服务于声部功能和用户想要的听感。先确定声部承担什么作用、需要怎样的声音，再决定采样名称和变体。',
    '原则：创作模型自主决定配器。场景或图片中的环境、材质、空间和情绪可帮助推导亮度、厚度、质感、起音、尾音和混响等偏好；不要机械套用固定配器，也不必为每个维度设条件。oddeNova 主要创作纯器乐：有主旋律时交给乐器（简报要伴奏或编曲时不写主旋律，见《作曲与编曲》），类人声音色（合唱、oohs/aahs、类人声合成主音或铺底、人声切片）只做色彩和点缀，不承担主旋律，也不模拟真人演唱，用户明确要人声时除外。',
    '知识：searchSamples 可检索采样文件、GM SoundFont 预设、内置合成器与噪声，以及目录收录的示例曲目采样。目录类别用于确认声源，名称或类别中的“类人声”“人声”说明它听起来像人在发声。未知字段表示缺少依据，单个音区和参数设置的标注只代表对应试听。',
    '引导：新增或替换音色时，先调用 searchSamples，通过 queries 数组按声部类别和真正相关的听感偏好检索，每组用唯一 id 对应返回的候选；已确定的多组需求可合并为一次调用，单组或依赖前次结果的需求可单独补查，再结合类别、奏法、标注和变体差异选择。相同需求已有可用查询结果时可以复用；某组无匹配或失败时，保留其他有效结果，按需调整该组查询。遵循返回的 playback 示例，区分数组变体与音高映射，结合实际演奏音区判断。',
    '边界：用户指定具体采样时尊重其选择；无需更换的已有音色可以保留。新音色的名称和调用方式以检索结果的 playback 为准。检索失败或没有合适候选时，可以调整查询补查，或改用速查表中的内置合成器与常用鼓名，但不能把名称联想或推测当作已经验证的声音特征。',
    '自检：这个声音是否支持当前声部和场景？有主旋律时是否由乐器承担？具体音色判断有哪些目录或标注依据，哪些仍是推测？避免仅凭熟悉的名称跳过选样检索。',
  ].join('\n'),

  en: [
    '## Choose samples by audible characteristics',
    'Goal: make each timbre serve its musical role and the requested listening experience. Determine the role and desired sound before choosing a sample name and variant.',
    'Principles: decide instrumentation creatively. The environment, materials, space, and mood of a scene or image can inform brightness, body, texture, attack, tail, and reverb preferences; avoid fixed instrumentation formulas and do not require a preference for every dimension. oddeNova makes mostly instrumental music: when the piece has a melody, give it to an instrument (an accompaniment or arrangement brief leaves the melody out; see "Composition and arrangement"), and use vocal-like timbres (choirs, oohs/aahs, vocal-like synth leads or pads, vocal chops) only as color and ornament — never as the melodic lead or to imitate a real singer — unless the user explicitly asks for vocals.',
    'Knowledge: searchSamples can retrieve sample files, GM SoundFont presets, built-in synths and noise, and cataloged featured-track samples. Catalog categories establish source identity; "vocal-like" or "vocals" in a category means the sound reads as a human voice. Unknown fields provide no evidence, and an annotation describes the register and settings heard in the reference audio.',
    'Guidance: before adding or replacing a timbre, call searchSamples with a queries array of role/category and relevant audible preferences, using a unique id per query to match its returned candidates. Batch requirements already known together; a single requirement or one depending on earlier results can be searched separately. Choose using category, articulation, annotations, and variant differences. Reuse available results when requirements are unchanged; if one group has no matches or fails, retain other valid results and refine that query as needed. Follow playback examples, distinguish indexed variants from pitch maps, and consider the actual playing register.',
    'Boundaries: honor explicitly requested samples and retain existing sounds that do not need replacement. Take the name and playback of a new sound from the search results. If lookup fails or no candidate fits, refine the query or fall back to the built-in synths and common drum names in the cheat sheet; do not present associations inferred from names as verified sound characteristics.',
    'Review: does the sound support this role and scene? When there is a melody, is it carried by an instrument? Which specific timbre judgments have catalog or annotation evidence, and which remain assumptions? Familiar names alone do not justify skipping retrieval.',
  ].join('\n'),
};
