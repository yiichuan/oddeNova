import { EXPLORE_PATH, exploreMetadata, exploreMetaTags, isExplorePath } from '../../shared/explore';
import type { InterfaceLanguage } from './language-preferences';
import type { PrimaryNavItem } from '../components/nav/PrimaryNav';

export function currentPage(): PrimaryNavItem {
  if (isExplorePath(location.pathname)) return 'featured';
  const page = history.state?.oddeNovaPage;
  return page === 'favorites' || page === 'audition' || page === 'settings' ? page : 'home';
}

// Only crossing the Explore boundary adds a history entry. Other workspaces
// still share the studio URL, but Back should restore the one we left.
export function navigateWorkspace(from: PrimaryNavItem, to: PrimaryNavItem) {
  const entering = to === 'featured';
  if (entering === isExplorePath(location.pathname)) {
    if (!entering && history.state?.oddeNovaPage && history.state.oddeNovaPage !== to) {
      history.replaceState({ ...history.state, oddeNovaPage: to }, '');
    }
    return;
  }
  if (entering) history.replaceState({ ...history.state, oddeNovaPage: from }, '');
  const path = entering ? EXPLORE_PATH : '/';
  history.pushState({ ...history.state, oddeNovaPage: to }, '', path + location.search + location.hash);
}

export function syncWorkspaceMetadata() {
  const path = isExplorePath(location.pathname) ? EXPLORE_PATH : '/';
  const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!canonical) return;
  canonical.href = new URL(path, canonical.href).href;
  const og = document.querySelector<HTMLMetaElement>('meta[property="og:url"]');
  if (og) og.content = canonical.href;
}

export function applyExploreMetadata(language: InterfaceLanguage) {
  const copy = exploreMetadata[language];
  const title = document.head.querySelector('title');
  const originalTitle = title?.dataset.studio ?? document.title;
  document.title = copy.title;
  const originals = new Map<HTMLMetaElement, string>();
  for (const [tag, field] of Object.entries(exploreMetaTags)) {
    const meta = document.head.querySelector<HTMLMetaElement>(`meta[${tag}]`);
    if (!meta) continue;
    originals.set(meta, meta.dataset.studio ?? meta.content);
    meta.content = copy[field];
  }
  return () => {
    document.title = originalTitle;
    for (const [meta, content] of originals) meta.content = content;
  };
}
