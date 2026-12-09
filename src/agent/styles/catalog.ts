// The style catalog: ids, names and aliases only, small enough to load with the
// tool schemas. Sample search and the sample library tag genres with every id;
// only the styles in GUIDE_STYLE_IDS have a card (text loads on first use, ./index.ts).

import type { StyleEntry } from './types';

export const STYLE_CATALOG: readonly StyleEntry[] = [
  { id: 'lofi', name: 'Lo-fi 嘻哈 / Lo-fi hip hop', aliases: ['lofi', 'chillhop', '低保真', '学习音乐', 'study beats'] },
  { id: 'jazz', name: '爵士 / Jazz', aliases: ['swing', 'jazz ballad', '爵士抒情', '摇摆', 'bebop', '咖啡馆爵士'] },
  { id: 'bossa-nova', name: '波萨诺瓦 / Bossa nova', aliases: ['bossa', 'samba', '巴西', '拉丁轻音乐'] },
  { id: 'city-pop', name: '城市流行 / City pop', aliases: ['citypop', '日系', '80年代日本流行', 'シティポップ'] },
  { id: 'rnb-soul', name: 'R&B / 灵魂乐 / Neo-soul', aliases: ['rnb', 'r&b', 'soul', 'neo soul', '节奏布鲁斯'] },
  { id: 'classical-piano', name: '古典钢琴小品 / Classical piano', aliases: ['古典', '浪漫派', '圆舞曲', '夜曲', 'waltz', 'nocturne', 'etude'] },
  { id: 'folk', name: '民谣 / Folk & acoustic', aliases: ['acoustic', '原声', '吉他弹唱', 'indie folk', '乡村'] },
  { id: 'chinese-style', name: '中国风 / Chinese style', aliases: ['国风', '古风', '民乐', '五声', 'guzheng', 'erhu'] },
  { id: 'cinematic', name: '电影配乐 / Cinematic', aliases: ['film score', 'epic', '史诗', '管弦', 'orchestral', '预告片'] },
  { id: 'ambient', name: '氛围音乐 / Ambient', aliases: ['drone', '冥想', 'meditation', '环境音乐', 'new age'] },
  { id: 'house', name: 'House / Deep house', aliases: ['deep house', '浩室', 'disco house', 'garage'] },
  { id: 'techno', name: 'Techno / Minimal', aliases: ['minimal', '科技舞曲', 'berlin', 'industrial'] },
  { id: 'hiphop-trap', name: '嘻哈与 Trap / Hip hop & trap', aliases: ['trap', 'boom bap', '说唱伴奏', 'drill', '808'] },
  { id: 'synthwave', name: '合成器浪潮 / Synthwave', aliases: ['retrowave', 'outrun', '80s', 'vaporwave', '赛博朋克'] },
  { id: 'pop', name: '流行 / Pop', aliases: ['pop ballad', '华语流行', '抒情', 'k-pop', 'mandopop'] },
  { id: 'rock', name: '摇滚 / Rock', aliases: ['indie rock', 'post rock', '独立摇滚', '后摇', 'band'] },
  { id: 'chiptune', name: '芯片音乐 / Chiptune', aliases: ['8-bit', '8bit', '像素', '游戏音乐', 'game music'] },
];

export const STYLE_IDS = STYLE_CATALOG.map(entry => entry.id);

/** Styles the styleGuide tool has a card for. */
export const GUIDE_STYLE_IDS: readonly string[] = ['city-pop'];
export const GUIDE_STYLE_CATALOG = STYLE_CATALOG.filter(entry => GUIDE_STYLE_IDS.includes(entry.id));

/** At most this many styles per lookup: a fusion names two or three, never the whole catalog. */
export const MAX_STYLES_PER_LOOKUP = 3;
