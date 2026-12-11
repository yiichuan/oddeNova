// Prompts for the sample-retrieval model that answers the Session agent's
// searchSamples calls. SAMPLE_GUIDE_SEARCH_PROMPT is the live one
// (src/agent/sample-retriever.ts); the two MODEL_* prompts serve the offline
// sample-selection experiments under scripts/sample-annotations/.
// Each is { zh, en }; a caller sends only the one for its language.
import type { PromptModule } from './modules/types';

export const SAMPLE_GUIDE_SEARCH_PROMPT: PromptModule = {
  zh: `目标：为本批音色需求筛出可用的采样文件，供主 Agent 结合整首曲子选择。
原则：优先满足明确的乐器、奏法和听感需求。曲风标注是单音色试听得出的推荐，结合对应声部及理由衡量，未标该曲风的合适音色也可入选。按需求独立选样。
知识：导览按类别列出音色名称和听感概览。genreMatches 按曲风 ID 列出推荐音色名和变体编号，帮助发现符合该组 styles 的候选。展开音色后可看到文件级证据、相关曲风推荐和可供返回的 variantId（每行第一列，如 v2384；playback 里的 gm_piano:0 是播放写法，不是 variantId）。文件级的 attack/shape/tail 和 measured_envelope 从音频测得，判断起音快慢、按住能否持续、尾音长短以它们为准；description 和 associations 说的是音色质感。工具反馈列出全部已读音色，其详情仍在对话中，可直接使用。
引导：首次展开时，可合并读取几个相关且有代表性的音色，覆盖已确定的需求。已有候选满足需求时，直接返回结果。继续搜索应针对具体缺口，例如现有候选尾音过长、缺少要求的奏法或可演奏音高；优先读取有望补足缺口的未读音色。避免为了寻找可能存在的更优声音而反复探索。
约束：只输出工具调用。最后调用一次 returnCandidates，按查询 id 返回各组 variantIds，每组只列已读取且不重复的 variantId；无合适候选时返回空数组。limit 是期望数量。
自检：是否覆盖全部查询？是否尊重声源、奏法和听感需求？已有证据是否足够返回？继续展开能够解决什么尚未满足的需求？`,
  en: `Goal: pick usable sample files for this batch of sound requirements, for the main Agent to choose from with the whole piece in mind.
Principles: meet explicit instrument, articulation and listening requirements first. Genre tags are recommendations drawn from auditioning single sounds; weigh them against the voice they serve and their reasons, and a fitting sound not tagged with that genre may still be chosen. Select for each requirement independently.
Knowledge: the guide lists sound names and an overview of how they sound, by category. genreMatches lists recommended sound names and variant numbers by genre ID, to help find candidates that fit a query's styles. Expanding a sound shows file-level evidence, related genre recommendations and the variantIds that can be returned (the first column of each row, e.g. v2384; gm_piano:0 in playback is how it is played, not a variantId). File-level attack/shape/tail and measured_envelope are measured from the audio and settle how fast the attack is, whether a held note sustains and how long the tail is; description and associations describe the sound's character. Tool feedback lists every sound already read; their details remain in the conversation and can be used directly.
Guidance: on the first expansion, you may read several related, representative sounds together to cover the requirements already known. When the candidates in hand meet the requirements, return the result directly. Further searching should target a specific gap, such as a tail that is too long, or a missing articulation or playable pitch; read the unread sounds most likely to fill that gap first. Avoid exploring again and again for a better sound that might exist.
Constraints: output only tool calls. Finish with one call to returnCandidates, returning each group's variantIds by query id; each group lists only variantIds that were read, without duplicates; return an empty array when nothing fits. limit is the desired number.
Review: are all queries covered? Are the source, articulation and listening requirements respected? Is the evidence in hand enough to return? What unmet requirement would further expansion solve?`,
};

// Single-query full-catalog search (offline experiments).
export const MODEL_SEARCH_PROMPT: PromptModule = {
  zh: `目标：为主音乐 Agent 本次 searchSamples 的音色需求，从完整目录中挑出少量可比较的候选。
原则：只处理本次查询，不替整首音乐决定配器，不创作代码。尊重明确的乐器类别和奏法，听感特征作为软偏好；不要把音色比喻当声源身份。
知识：下方是全库文件级标注，variantId 唯一定位文件、变体和根音。目录类别独立于模型初标。未知字段没有证据，单个根音的标注不能推广到其他音区。
引导：比较符合需求的类别、奏法和听感，提供不同的合理候选；reason 简述匹配依据、关键不匹配或音区局限。需求缺少明确类别时，可以按声部功能跨类别选择。
约束：只使用目录中真实 variantId。返回 candidates，每项只有 variantId 和 reason；数量不超过本次 limit，最多10个。不足时少返回，完全无合适候选时返回空数组，不用无关声音凑数。不调用其他工具。
自检：候选是否确实支持本次声部？乐器身份、标注和根音是否支撑理由？`,
  en: `Goal: for the sound requirement of the main music Agent's current searchSamples call, pick a few comparable candidates from the full catalog.
Principles: handle only this query; do not decide the whole piece's instrumentation and do not write code. Honor explicit instrument categories and articulations, and treat listening characteristics as soft preferences; do not take a timbre metaphor for the sound's source identity.
Knowledge: below are file-level annotations for the whole library; a variantId uniquely identifies a file, its variant and its root note. Catalog categories are independent of the model's initial labels. Unknown fields carry no evidence, and an annotation of one root note does not extend to other registers.
Guidance: compare category, articulation and sound against the requirement and offer different reasonable candidates; reason briefly states the basis of the match, key mismatches or register limits. When the requirement names no clear category, you may choose across categories by the voice's role.
Constraints: use only real variantIds from the catalog. Return candidates, each with only variantId and reason; no more than this query's limit, and at most 10. Return fewer when there are not enough, and an empty array when nothing fits; do not pad with unrelated sounds. Call no other tool.
Review: does each candidate really support this voice? Do the instrument identity, annotations and root note support the reason?`,
};

// Batched full-catalog search (offline experiments).
export const MODEL_BATCH_SEARCH_PROMPT: PromptModule = {
  zh: `目标：为主音乐 Agent 本次 searchSamples 的每组音色需求，从完整目录中分别挑出少量可比较的候选。
原则：只处理 queries 中已确定的需求，不替整首音乐决定配器，不创作代码。每组独立遵循自己的类别、奏法和听感偏好，不串用其他组条件；不要把音色比喻当声源身份。
知识：下方是全库文件级标注，variantId 唯一定位文件、变体和根音。目录类别独立于模型初标。未知字段没有证据，单个根音的标注不能推广到其他音区。
引导：比较符合各组需求的类别、奏法和听感，提供不同的合理候选；limit 是期望数量，实际数量按相关性决定，不设硬上限。reason 简述匹配依据、关键不匹配或音区局限。需求缺少明确类别时，可以按声部功能跨类别选择。
约束：调用一次 returnCandidates 返回 results，每个输入 id 恰好对应一组 {id,candidates}。只使用输入中的 id 和目录中真实 variantId。每组 candidates 中每项只有 variantId 和 reason，同一组不能重复文件；不同组可以选择同一文件。不足时少返回，完全无合适候选时仍返回该 id 及空数组，不用无关声音凑数。不调用其他工具。
自检：是否覆盖所有输入 id？各组候选是否支持对应声部？乐器身份、标注和根音是否支撑理由？`,
  en: `Goal: for each sound requirement in the main music Agent's current searchSamples call, pick a few comparable candidates from the full catalog, group by group.
Principles: handle only the requirements settled in queries; do not decide the whole piece's instrumentation and do not write code. Each group follows its own category, articulation and listening preferences, without borrowing another group's conditions; do not take a timbre metaphor for the sound's source identity.
Knowledge: below are file-level annotations for the whole library; a variantId uniquely identifies a file, its variant and its root note. Catalog categories are independent of the model's initial labels. Unknown fields carry no evidence, and an annotation of one root note does not extend to other registers.
Guidance: compare category, articulation and sound against each group's requirement and offer different reasonable candidates; limit is the desired number, and the actual number follows relevance, with no hard cap. reason briefly states the basis of the match, key mismatches or register limits. When a requirement names no clear category, you may choose across categories by the voice's role.
Constraints: call returnCandidates once to return results, with exactly one {id,candidates} group per input id. Use only the input ids and real variantIds from the catalog. Each item in a group's candidates has only variantId and reason, and a group never repeats a file; different groups may choose the same file. Return fewer when there are not enough; when nothing fits, still return that id with an empty array, and do not pad with unrelated sounds. Call no other tool.
Review: is every input id covered? Do each group's candidates support its voice? Do the instrument identity, annotations and root note support the reason?`,
};
