import { useContext, type ReactNode } from 'react';
import { BarSeekContext } from './bar-time-keys';
import { ReplyKey } from './ReplyKey';
import { t } from '../../lib/i18n';

/** A time key in a reply (see `bar-time-keys.ts`). */
export function BarTimeKey({ bar, children }: { bar: number; children: ReactNode }) {
  const seek = useContext(BarSeekContext);
  if (!seek) return null;
  return (
    <ReplyKey
      data={{ 'data-bar-time-key': bar }}
      label={t('jumpToBar').replace('{bar}', String(bar))}
      onPress={() => seek(bar)}
    >
      {children}
    </ReplyKey>
  );
}
