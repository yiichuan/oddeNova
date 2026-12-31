import { type ComponentPropsWithRef, useCallback, useEffect, useRef, useState } from 'react';
import ControlHoverLabel from './ControlHoverLabel';
import { anchorAbove, type ControlHoverLabelAnchor } from './control-hover-anchor';

export default function ControlHoverButton({
  label,
  shortcutLabel,
  hoverLabel = label,
  hoverDelayMs = 0,
  children,
  ...buttonProps
}: ComponentPropsWithRef<'button'> & { label: string; shortcutLabel?: string; hoverLabel?: string | false; hoverDelayMs?: number }) {
  const [pointerAnchor, setPointerAnchor] = useState<ControlHoverLabelAnchor | null>(null);
  const [focusAnchor, setFocusAnchor] = useState<ControlHoverLabelAnchor | null>(null);
  const pointerTimer = useRef<number | undefined>(undefined);
  const cancelPointerReveal = useCallback(() => {
    window.clearTimeout(pointerTimer.current);
    pointerTimer.current = undefined;
  }, []);

  useEffect(() => cancelPointerReveal, [cancelPointerReveal]);

  return (
    <>
      <button
        type="button"
        {...buttonProps}
        aria-label={label}
        onPointerEnter={(event) => {
          if (event.pointerType === 'touch') return;
          const button = event.currentTarget;
          cancelPointerReveal();
          if (hoverDelayMs === 0) {
            setPointerAnchor(anchorAbove(button));
          } else {
            pointerTimer.current = window.setTimeout(() => {
              pointerTimer.current = undefined;
              setPointerAnchor(anchorAbove(button));
            }, hoverDelayMs);
          }
        }}
        onPointerLeave={() => {
          cancelPointerReveal();
          setPointerAnchor(null);
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) setFocusAnchor(anchorAbove(event.currentTarget));
        }}
        onBlur={() => setFocusAnchor(null)}
      >
        {children}
      </button>
      {hoverLabel && <ControlHoverLabel anchor={pointerAnchor ?? focusAnchor} label={hoverLabel} shortcutLabel={shortcutLabel} />}
    </>
  );
}
