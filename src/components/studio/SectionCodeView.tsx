import { useMemo } from 'react';
import { t } from '../../lib/i18n';
import { highlightOddenovaLines } from '../../lib/oddenova-syntax-highlight';
import './live-code-preview.css';

export type CodeView = 'tracks' | 'sections';

/**
 * The section view (stack + arrange) laid over the editor, read-only: the track
 * view in the editor is what plays and what edits go to (plan §3.6). Uses the
 * live preview's rows so both read as the same code surface.
 */
export function SectionCodeView({ code }: { code: string }) {
  const highlighted = useMemo(() => highlightOddenovaLines(code), [code]);
  return (
    <div tabIndex={0} role="region" aria-label={t('codeViewSectionsLabel')}
      data-testid="code-panel-section-view"
      className="live-code-preview absolute inset-0 z-[241] overflow-auto bg-conversation-surface text-text-primary">
      <pre className="m-0">
        {highlighted.map((tokens, index) => (
          <span key={index} className="live-code-row">
            <span aria-hidden="true" className="live-code-gutter">{index + 1}</span>
            <span className="live-code-clear min-w-0">
              {tokens.length
                ? tokens.map(({ text, color }, tokenIndex) => (
                  <span key={tokenIndex} style={color ? { color } : undefined}>{text}</span>
                ))
                : '​'}
            </span>
          </span>
        ))}
      </pre>
    </div>
  );
}

/** Floating two-way switch between the track view and the section view. */
export function CodeViewToggle({ view, onChange }: { view: CodeView; onChange: (view: CodeView) => void }) {
  const options: { value: CodeView; label: string }[] = [
    { value: 'tracks', label: t('codeViewTracks') },
    { value: 'sections', label: t('codeViewSections') },
  ];
  return (
    <div role="radiogroup" aria-label={t('codeViewToggle')} data-testid="code-panel-view-toggle"
      className="absolute right-[8px] top-[8px] z-[255] flex rounded-full border border-border bg-conversation-surface p-0.5 text-[11px] shadow-sm">
      {options.map(option => (
        <button key={option.value} type="button" role="radio" aria-checked={view === option.value}
          data-code-view={option.value}
          onClick={() => onChange(option.value)}
          className={`rounded-full px-2.5 py-0.5 transition-colors ${view === option.value
            ? 'bg-surface-hover text-text-primary'
            : 'text-text-secondary hover:text-text-primary'}`}>
          {option.label}
        </button>
      ))}
    </div>
  );
}
