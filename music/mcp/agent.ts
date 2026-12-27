// Tool definitions shared by the Codex Agent MCP endpoint and the admin tool directory.
import { defaultSeconds, maxSeconds, maxEnd } from './listen-range';
import { DEFAULT_SAMPLE_LIMIT } from '../../src/lib/sample-search-batch';
import { suggestionHelp } from '../../shared/codex-reply';

type Capabilities = { auditionOnly?: boolean; humming?: boolean; listening?: boolean; links?: ReadonlySet<string> };

export function agentTools(zh: boolean, capabilities: Capabilities) {
  const music = musicTool(zh, capabilities);
  if (capabilities.auditionOnly) {
    const { view, args } = music.inputSchema.properties;
    const read = { ...music, description: zh ? '只读查询作品的演奏事件或音轨。' : 'Read the piece’s events or tracks.',
      inputSchema: { ...music.inputSchema, properties: { mode: { type: 'string', enum: ['piece'] }, view, args } } };
    return [read, ...pickerTools(zh)];
  }
  return [music, ...pickerTools(zh), ...(capabilities.humming ? [hummingTool(zh)] : []), ...(capabilities.listening ? [listenTool(zh)] : [])];
}

function hummingTool(zh: boolean) {
  return {
    name: 'readHumming',
    description: zh
      ? '读取简报 hummingTakes 中的哼唱，返回音高、时值、休止、音高轮廓和可用的风格分析。已有完整转写见 hummingReadings。'
      : 'Read hummingTakes from the brief for pitches, timing, rests, pitch contours and available style analysis. Full readings already supplied are in hummingReadings.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { takes: { type: 'array', minItems: 1, items: { type: 'integer', minimum: 1 },
        description: zh ? '录音编号，省略时读取本条消息的全部录音。' : 'Take numbers. Omit for all takes in this message.' } },
    },
  };
}

function listenTool(zh: boolean) {
  return {
    name: 'listen',
    description: zh
      ? `试听当前草稿，返回 MP3 音频。结束时间不超过 ${maxEnd} 秒。失败时核对范围。`
      : `Hear the current draft as MP3 audio. End by ${maxEnd} seconds. Check the range on failure.`,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        start: { type: 'number', minimum: 0, default: 0, description: zh ? '起点（秒）' : 'Start in seconds' },
        seconds: { type: 'number', minimum: 0.1, maximum: maxSeconds, default: defaultSeconds },
        purpose: { type: 'string', description: zh ? '告诉听众想听清什么。' : 'Tell the listener what to check.' },
      },
    },
  };
}

export function musicTool(zh: boolean, { listening, links }: Capabilities = {}) {
  const text = (cn: string, en: string) => zh ? cn : en;
  const string = { type: 'string' };
  const bar = { type: 'integer', minimum: 1 };
  const voice = { ...string, minLength: 1, description: text('谱中的 V: 标识。', 'V: ID in the score.') };
  const feedback = listening ? { feedback: { type: 'object', required: ['observation', 'decision'],
    properties: { observation: string, decision: string } } } : {};
  return {
    name: 'music',
    description: text(
      'samples 用 index 锁定试听候选。mix 按 layers 批量设置谱面声部的参数，固定 attack 或 release 会替换自动包络。edit 用 oldText 唯一匹配替换为 newText，仅改手写部分。score 按声部合并 abc 或 drums，返回读数和警告，写入即修改草稿。可随谱或单独交 details 记录声部说明和建议。piece 查演奏事件或音轨。validate 排查运行错误。',
      'samples selects a preview by index. mix sets controls by scored layer. Fixed attack or release replaces automatic phrasing. edit replaces unique oldText with newText for hand-written parts only. score merges abc or drums by voice and returns notation details and warnings. Each write changes the draft. Attach details or send them separately for layer notes and suggestions. piece reads events or tracks. validate diagnoses runtime errors.'),
    inputSchema: {
      type: 'object', required: ['mode'], additionalProperties: false,
      properties: {
        mode: { type: 'string', enum: ['samples', 'score', 'mix', 'edit', 'piece', 'validate', ...(links ? ['page'] : [])] },
        bpm: { type: 'number', exclusiveMinimum: 0, description: text('仅用于已有作品单独改速。写谱用 Q:，按谱面拍号计拍。', 'Tempo-only edits on existing music. Use Q: in notation. Count beats in the written meter.') },
        oldText: string, newText: string,
        layers: { type: 'object', additionalProperties: { type: 'object', additionalProperties: false,
          properties: mixControls } },
        resetMix: { type: 'object', description: text(
          'score 重写同声部沿用显式混音值，换音色仅沿用 gain、pan。随重写传声部名到参数名数组以清除旧值，新值优先。',
          'A score rewrite retains explicit controls, only gain and pan on sound change. Map voice names to controls to forget on rewrite. New values win.'),
          additionalProperties: { type: 'array', items: { ...string, enum: Object.keys(mixControls) } } },
        index: { type: 'integer', minimum: 1, description: text('最近试听列表中的序号。', 'Position in the latest preview list.') },
        view: { ...string, enum: ['overview', 'notes', 'contour', 'time', 'tracks'] },
        args: { type: 'object', description: text('piece 的 view 与 args 同级。notes 在 args 用 from、to（小节从 1 起）、layers，多个片段合并为 ranges 数组，共至多 16 小节，含时间。time 用 bars 或 times（秒）。', 'Put view beside args. For notes pass from/to (one-based bars) and layers, or batch these in ranges, 16 bars total with times. For time pass bars or times in seconds.') },
        ...(links && { url: { ...string, description: text('page 只读本轮用户提供的网址。', 'page reads only URLs supplied by the user this turn.') } }),
        ...feedback,
        plan: { type: 'object', required: ['form'], description: text(
          'mode=score 首笔将完整曲式和 abc 或 drums 一起提交，按音乐内容命名。后续省略即沿用。',
          'In mode=score send the complete named form together with abc or drums on the first write. Omit later to keep it.'), properties: {
          summary: { ...string, maxLength: 160, description: text(
            '多段作品用一句日常语言向听众概括音乐的起伏。和弦和逐段说明放在详情里。',
            'For multiple sections, summarize the musical arc for listeners in one plain sentence. Keep chords and section notes in the details.') },
          rationale: string,
          harmony: { ...string, description: text('逐小节和弦，用 | 分隔。', 'Chords per bar separated by |.') },
          lead: { type: 'object', required: ['voice'], properties: {
            voice, anchors: { type: 'array', items: { type: 'object', required: ['bar', 'note'],
              properties: { bar, note: { ...string, description: text('带八度的音名，如 A5。', 'Pitch with octave, e.g. A5.') } } } },
          } },
          motif: { type: 'object', required: ['voice', 'bars'], properties: {
            voice, about: string,
            bars: { type: 'array', minItems: 1, items: bar,
              description: text('动机每次开始的小节号，从 1 计，首次在前。', 'Start bars of the motif, one-based, first statement first.') },
            length: { ...bar, default: 1, description: text('动机持续的小节数。', 'Motif length in bars.') },
          } },
          form: { type: 'array', minItems: 1, items: { type: 'object', required: ['name', 'bars'],
            properties: { name: { ...string, minLength: 1 }, bars: bar, about: string } } },
        } },
        sounds: { type: 'object', additionalProperties: string, description: text(
          'score 选音未定时在 V: 写 sound=pending。之后单传 mode=score 和 sounds，按 pendingSounds 中的声部名绑定可播放音色，如 {"BASS":"jvbass:0"}。全部绑定后才能试听或交付。',
          'For score, write sound=pending on V: lines while choosing sounds. Later send mode=score and sounds alone, mapping pendingSounds names to playable values, e.g. {"BASS":"jvbass:0"}. Bind all before audio or delivery.') },
        abc: { ...string, description: text('用 ABC 写出各声部的全部小节，重复乐句也逐次写出。写 M、L、Q、K 和带 sound 的 V 声部。按 M÷L 核对每小节时值。| 只分小节，拍间用空格。示例 M:4/4、L:1/16 时 C4 D4 E4 F4 | 共 16 单位。', 'Write every bar of each ABC voice, including repeated phrases. Include M, L, Q, K and V voices with sound. Each bar holds M divided by L units. Separate beats with spaces, whole bars with |. At M:4/4 and L:1/16, C4 D4 E4 F4 | totals 16 units.') },
        drums: { ...string, description: text('鼓谱单独起稿时写 M、Q。用 | 分小节，每拍一组，整小节休止用 Z，连续四小节休止可写 Z4。', 'When starting with drums alone, include M and Q. Use | between bars and one group per beat. Z rests one bar, Z4 rests four.') },
        details: { type: 'object', properties: {
          layerNotes: { type: 'array', items: { type: 'object', properties: { layer: string, note: string }, required: ['layer', 'note'] } },
          suggestions: { type: 'array', description: text(suggestionHelp.zh, suggestionHelp.en), items: string, maxItems: 3 },
        } },
      },
    },
  };
}

const unit = { type: 'number', minimum: 0, maximum: 1 };
const frequency = { ...unit, maximum: 24000 };
const time = { ...unit, maximum: 60 };
export const mixControls = {
  gain: { ...unit, maximum: 4 }, pan: unit, lpf: frequency, hpf: frequency, room: unit, delay: unit,
  attack: time, decay: time, sustain: unit, release: time,
};

function candidateCount(zh: boolean) {
  return zh
    ? `每个声部默认期望 ${DEFAULT_SAMPLE_LIMIT} 个候选，可按匹配程度增减。`
    : `By default, aim for ${DEFAULT_SAMPLE_LIMIT} candidates per part. Return more or fewer based on relevance.`;
}

function pickerTools(zh: boolean) {
  const id = { type: 'string', pattern: '^[0-9a-f]{12}$' };
  return [
    {
      name: 'readSampleDetails',
      description: zh
        ? '仅选音助手。按导览中的准确名称批量读取文件级听感、实测包络、音高和播放信息。remaining 里的名称可续读，opened 已读完，missing 未找到。'
        : 'Sound Picker only. Read file descriptions, measured envelopes, pitches and playback by exact guide names. Request names in remaining again to continue. opened lists completed names and missing lists unknown names.',
      inputSchema: { type: 'object', additionalProperties: false, required: ['names'], properties: {
        names: { type: 'array', minItems: 1, maxItems: 24, items: { type: 'string', minLength: 1, maxLength: 100 } },
        style: { type: 'string', minLength: 1, maxLength: 100, description: zh ? '可选曲风，仅补充相关推荐。' : 'Optional genre for advisory matches.' },
      } },
    },
    {
      name: 'returnCandidates',
      description: zh
        ? '仅选音助手。一次提交全部声部。roles 按声部名称列已读详情首列的 variantId，首选在前，音色互异，无合适项填空数组。成功后创作 Agent 可取结果，返回可播放的 sound。'
        : 'Sound Picker only. Submit all parts together. Map each part in roles to variantIds from the first column of read details, preferred first, distinct sounds. Use [] for no match. Publishes to the Session Agent and returns playable sounds.',
      inputSchema: { type: 'object', additionalProperties: false, required: ['roles'], properties: {
        roles: { type: 'object', description: candidateCount(zh), minProperties: 1, maxProperties: 32,
          additionalProperties: { type: 'array', items: id, uniqueItems: true } },
      } },
    },
    {
      name: 'getPickedSamples',
      description: zh
        ? '仅创作 Agent。读取本轮选音结果和试听 ID。verified 为真时按 roles 的顺序选用 sound。为假时选音助手尚未提交。'
        : 'Session Agent only. Get this turn’s picks and preview IDs. Use ranked sounds in roles when verified. False means no submission yet.',
      inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    },
  ];
}
