export const EXPLORE_PATH = '/explore';

export function isExplorePath(path: string) {
  return path === EXPLORE_PATH || path === EXPLORE_PATH + '/';
}

export const exploreMetadata = {
  zh: {
    title: '精选音乐 | oddeNova',
    description: '试听精选的 Strudel 音乐，探索背后的代码，通过对话重新演绎。',
  },
  en: {
    title: 'Featured Music | oddeNova',
    description: 'Listen to handpicked Strudel tracks. Explore the code. Remix them through conversation.',
  },
};

export const exploreMetaTags = {
  'name="description"': 'description',
  'property="og:title"': 'title',
  'property="og:description"': 'description',
  'name="twitter:title"': 'title',
  'name="twitter:description"': 'description',
} as const;
