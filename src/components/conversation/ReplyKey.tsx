import { useEffect, useRef, useState, type ReactNode } from 'react';

// Dots only for a press that is actually waiting (a sound loading); a cached
// sound answers before this and the key never flickers.
const DOTS_DELAY_MS = 120;

/**
 * A keycap in a reply — a time, a note, a chord — drawn as the composer's Tab
 * key. While its action is still working (a sound loading, playback starting)
 * the label gives way to three pulsing dots; the label keeps its width so the
 * line does not move.
 */
export function ReplyKey({ onPress, label, className = '', data, children }: {
  onPress: () => void | Promise<unknown>;
  label: string;
  className?: string;
  data: Record<`data-${string}`, string | number>;
  children: ReactNode;
}) {
  const [pending, setPending] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const press = () => {
    if (pending) return;
    const result = onPress();
    if (!(result instanceof Promise)) return;
    const timer = setTimeout(() => { if (mounted.current) setPending(true); }, DOTS_DELAY_MS);
    void result.catch(() => {}).finally(() => {
      clearTimeout(timer);
      if (mounted.current) setPending(false);
    });
  };

  return (
    <button
      type="button"
      {...data}
      className={`reply-time-key ${className}`.trim()}
      aria-label={label}
      aria-busy={pending || undefined}
      data-pending={pending || undefined}
      onClick={press}
    >
      <kbd className="chat-suggestion-key-cap">
        <span className="reply-key-label">{children}</span>
        {pending && (
          <span className="reply-key-dots" aria-hidden="true">
            <span /><span /><span />
          </span>
        )}
      </kbd>
    </button>
  );
}

/** The same keycap where nothing can be played: shown, not pressable. */
export function StaticReplyKey({ className = '', data, children }: {
  className?: string;
  data: Record<`data-${string}`, string | number>;
  children: ReactNode;
}) {
  return (
    <span {...data} className={`reply-time-key ${className}`.trim()} data-static>
      <kbd className="chat-suggestion-key-cap">{children}</kbd>
    </span>
  );
}
