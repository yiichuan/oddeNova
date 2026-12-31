import type { ButtonHTMLAttributes } from 'react';
import { useLanguage } from '../../hooks/useLanguage';
import { t } from '../../lib/i18n';
import { setLanguagePreference } from '../../lib/language-preferences';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { expanded?: boolean };

export default function LanguageToggle({ expanded, onClick, className = '', ...props }: Props) {
  const { language } = useLanguage();
  const label = t('switchLanguage');

  return (
    <button
      {...props}
      type="button"
      aria-label={label}
      title={expanded === false ? undefined : label}
      className={`flex h-10 shrink-0 items-center overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${className}`}
      onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        onClick?.(event);
        setLanguagePreference(language === 'zh' ? 'en' : 'zh');
      }}
    >
      <span className="flex size-10 shrink-0 items-center justify-center">
        {/* Phosphor Icons core, assets/regular/translate.svg · MIT (public/licenses/phosphor-icons-LICENSE.txt) */}
        <svg width="21" height="21" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" focusable="false">
          <path d="M247.15,212.42l-56-112a8,8,0,0,0-14.31,0l-21.71,43.43A88,88,0,0,1,108,126.93,103.65,103.65,0,0,0,135.69,64H160a8,8,0,0,0,0-16H104V32a8,8,0,0,0-16,0V48H32a8,8,0,0,0,0,16h87.63A87.76,87.76,0,0,1,96,116.35a87.74,87.74,0,0,1-19-31,8,8,0,1,0-15.08,5.34A103.63,103.63,0,0,0,84,127a87.55,87.55,0,0,1-52,17,8,8,0,0,0,0,16,103.46,103.46,0,0,0,64-22.08,104.18,104.18,0,0,0,51.44,21.31l-26.6,53.19a8,8,0,0,0,14.31,7.16L148.94,192h70.11l13.79,27.58A8,8,0,0,0,240,224a8,8,0,0,0,7.15-11.58ZM156.94,176,184,121.89,211.05,176Z" />
        </svg>
      </span>
      {expanded && <span className="ml-2 whitespace-nowrap text-sm">{label}</span>}
    </button>
  );
}
