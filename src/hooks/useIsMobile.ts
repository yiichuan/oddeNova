import { useCallback, useState, useSyncExternalStore } from 'react';
import { MOBILE_VIEWPORT_QUERY } from '../lib/mobile-viewport';

export function useIsMobile(): boolean {
  const [query] = useState(() => window.matchMedia(MOBILE_VIEWPORT_QUERY));
  const subscribe = useCallback((notify: () => void) => {
    query.addEventListener('change', notify);
    return () => query.removeEventListener('change', notify);
  }, [query]);

  // Read the same live breakpoint as the palette, even if its media event
  // reaches React before the layout's own listener.
  return useSyncExternalStore(subscribe, () => query.matches);
}
