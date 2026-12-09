import type { MouseEvent } from 'react';

/** Click handler for links to the web: a plain click opens the page in a new
 *  browser tab and the app stays where it is. Modified and middle clicks keep
 *  the browser's own behaviour. */
export function handleExternalLinkClick(event: MouseEvent<HTMLAnchorElement>): void {
  if (event.defaultPrevented || event.button !== 0
    || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const { href } = event.currentTarget;
  if (!/^https?:\/\//i.test(href)) return;
  event.preventDefault();
  // No window features: browsers open a tab, not a popup window.
  window.open(href, '_blank', 'noopener,noreferrer');
}
