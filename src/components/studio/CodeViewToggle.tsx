import { Layers, ListOrdered, LoaderCircle, type LucideIcon } from 'lucide-react';
import { t } from '../../lib/i18n';

export type CodeView = 'tracks' | 'arrange';

/**
 * Floating two-way switch between the track view (the session's code) and the
 * arrange() version generated from it. Shown only when the arrangement is
 * complex enough (see arrangement-sections.ts). Each option is an icon; hovering
 * one explains how that way of writing the code differs.
 */
export function CodeViewToggle({ view, pending, onChange }: {
  view: CodeView;
  /** The arrange version is being generated. */
  pending?: boolean;
  onChange: (view: CodeView) => void;
}) {
  const options: { value: CodeView; label: string; Icon: LucideIcon }[] = [
    { value: 'tracks', label: t('codeViewTracks'), Icon: Layers },
    { value: 'arrange', label: t('codeViewSections'), Icon: ListOrdered },
  ];
  return (
    <div role="radiogroup" aria-label={t('codeViewToggle')} aria-busy={pending || undefined} data-testid="code-panel-view-toggle"
      className="absolute right-[14px] top-[8px] z-[255] flex rounded-full border border-border bg-conversation-surface p-0.5 shadow-sm">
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
              className="pointer-events-none absolute right-0 top-full mt-1.5 hidden w-max max-w-[220px] rounded-md border border-border bg-conversation-surface px-2 py-1 text-left text-[11px] leading-snug text-text-primary shadow-sm group-hover:block">
              {description}
            </span>
          </button>
        );
      })}
    </div>
  );
}
