import { CircleHelp, Layers, ListOrdered, LoaderCircle, type LucideIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { t } from '../../lib/i18n';

export type CodeView = 'tracks' | 'arrange';

/**
 * Floating two-way switch between the track view (the session's code) and the
 * arrange() version generated from it. Shown only when the arrangement is
 * complex enough (see arrangement-sections.ts). The help button makes both
 * descriptions available on devices without hover.
 */
export function CodeViewToggle({ view, pending, onChange }: {
  view: CodeView;
  /** The arrange version is being generated. */
  pending?: boolean;
  onChange: (view: CodeView) => void;
}) {
  const helpRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const help = helpRef.current;
    if (!help) return;
    const ownerDocument = help.ownerDocument;
    const dismiss = (event: MouseEvent) => {
      if (help.open && !event.composedPath().includes(help)) help.open = false;
    };
    ownerDocument.addEventListener('click', dismiss, true);
    return () => ownerDocument.removeEventListener('click', dismiss, true);
  }, []);

  const options: { value: CodeView; label: string; Icon: LucideIcon }[] = [
    { value: 'tracks', label: t('codeViewTracks'), Icon: Layers },
    { value: 'arrange', label: t('codeViewSections'), Icon: ListOrdered },
  ];
  return (
    <div className="absolute right-[14px] top-[8px] z-[255] flex items-center rounded-full border border-border bg-conversation-surface p-0.5 shadow-sm has-[details[open]]:z-[261]">
      <div role="radiogroup" aria-label={t('codeViewToggle')} aria-busy={pending || undefined}
        data-testid="code-panel-view-toggle" className="flex">
        {options.map(({ value, label, Icon }) => {
          const loading = value === 'arrange' && pending;
          const description = loading ? t('codeViewGenerating') : label;
          return (
            <button key={value} type="button" role="radio" aria-checked={view === value}
              aria-label={description}
              data-code-view={value}
              disabled={pending}
              onClick={() => onChange(value)}
              className={`group relative flex h-6 w-7 items-center justify-center rounded-full transition-colors disabled:cursor-progress ${view === value
                ? 'bg-surface-hover text-text-primary'
                : 'text-text-secondary hover:text-text-primary'}`}>
              {loading
                ? <LoaderCircle aria-hidden="true" data-testid="code-view-loading" className="h-3.5 w-3.5 animate-spin" />
                : <Icon aria-hidden="true" className="h-3.5 w-3.5" />}
              <span aria-hidden="true"
                className="pointer-events-none absolute right-0 top-full mt-1.5 hidden w-max max-w-[220px] rounded-md border border-border bg-conversation-surface px-2 py-1 text-left text-[11px] leading-snug text-text-primary shadow-sm [@media(hover:hover)]:group-hover:block">
                {description}
              </span>
            </button>
          );
        })}
      </div>
      <details ref={helpRef} className="group/code-view-help ml-0.5 hidden border-l border-border pl-0.5 [@media(hover:none)]:block">
        <summary aria-label={t('codeViewHelp')}
          className="grid h-6 w-7 cursor-pointer list-none place-items-center rounded-full text-text-secondary group-open/code-view-help:bg-surface-hover [&::-webkit-details-marker]:hidden">
          <CircleHelp aria-hidden="true" className="size-3.5" />
        </summary>
        <ul className="absolute right-0 top-full mt-1.5 grid w-60 max-w-[calc(100vw-3rem)] gap-2 rounded-md border border-border bg-conversation-surface px-3 py-2 text-xs leading-snug text-text-primary shadow-sm">
          {options.map(({ value, label, Icon }) => (
            <li key={value} className="flex items-start gap-2">
              <Icon aria-hidden="true" className="mt-[calc((1lh_-_14px)/2)] size-3.5 shrink-0 text-text-secondary" />
              <span>{label}</span>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
