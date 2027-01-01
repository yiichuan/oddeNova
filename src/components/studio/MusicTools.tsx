import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, CircleHelp, Undo2, Redo2 } from 'lucide-react';
import { t } from '../../lib/i18n';
import { signature, validBpm, type MusicMap, type Signature } from '../../lib/track-music';

export interface MusicControl {
  music: MusicMap | null;
  meter?: Signature;
  select?: (meter: Signature) => void;
  overridden?: boolean;
  epoch: number;
  draft: boolean;
  apply?: (bpm: number) => boolean;
  history?: (redo: boolean, probe?: boolean) => boolean;
}

const choices = ['4/4', '3/4', '2/4', '6/8'];

export default function MusicTools({ control, dynamic }: { control: MusicControl; dynamic: boolean }) {
  const { music, meter, apply, history } = control;
  const [value, setValue] = useState<string | null>(null);
  const [popup, setPopup] = useState<'meter' | 'custom' | 'help' | 'error' | null>(null);
  const [num, setNum] = useState('5');
  const [den, setDen] = useState('4');
  const root = useRef<HTMLDivElement>(null);
  const fly = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const editingMap = useRef<MusicMap | null>(null);
  const editing = value !== null;
  const current = meter && meter.n + '/' + meter.d;
  const reason = dynamic ? t('trackDynamic') : !music ? t('trackUnmapped') :
    control.draft ? t('trackTempoDraft') : music.blocked || !apply ? t('trackUnsafeTempo') : '';
  const invalid = editing && !validBpm(value);
  const open = !!popup || invalid;
  useEffect(() => {
    if (!open) return;
    const place = () => {
      if (!root.current || !fly.current) return;
      const rect = root.current.getBoundingClientRect();
      const box = fly.current;
      box.style.left = Math.max(8, Math.min(rect.left, innerWidth - box.offsetWidth - 8)) + 'px';
      box.style.top = Math.max(8, Math.min(innerHeight - box.offsetHeight - 8,
        rect.bottom + box.offsetHeight + 14 > innerHeight ? rect.top - box.offsetHeight - 6 : rect.bottom + 6)) + 'px';
    };
    const close = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node) && !fly.current?.contains(e.target as Node)) setPopup(null);
    };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setPopup(null); };
    place();
    const observer = new ResizeObserver(place);
    if (fly.current) observer.observe(fly.current);
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open, popup]);
  const restoreFocus = () => {
    const tools = root.current?.closest('[data-track-tools]');
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) tools?.querySelector<HTMLButtonElement>('[data-tempo]')?.focus({ preventScroll: true });
    });
  };
  const finish = () => {
    if (!editing) return;
    setValue(null);
    if (editingMap.current?.identity !== music?.identity || editingMap.current?.cps !== music?.cps) {
      setPopup('error');
      return;
    }
    if (invalid) { setPopup('help'); return; }
    if (+value === music?.bpm) return;
    try {
      if (apply?.(+value)) return;
    } catch { /* Keep the confirmed value and offer another attempt. */ }
    setPopup('error');
  };
  const step = (delta: number) => {
    const base = value && validBpm(value) ? +value : music?.bpm ?? 0;
    setValue(String(Math.max(20, Math.min(400, +(base + delta).toFixed(2)))));
    field.current?.focus();
  };
  const choose = (s: string) => {
    const next = signature(s);
    if (next) { control.select?.(next); setPopup(null); }
  };
  const custom = num + '/' + den;
  return <div data-music-tools ref={root} className="flex items-center gap-1 text-xs tabular-nums">
    {current && !dynamic && <button type="button" data-meter disabled={!control.select} title={music?.assumed && !control.overridden ? t('trackMeterDefault') : undefined} className="track-tool-button gap-1" aria-expanded={popup === 'meter' || popup === 'custom'}
      onClick={() => {
        setNum(choices.includes(current) ? '5' : String(meter?.n));
        setDen(choices.includes(current) ? '4' : String(meter?.d));
        setPopup(popup === 'meter' || popup === 'custom' ? null : 'meter');
      }}>{current}<ChevronDown size={13}/></button>}
    {editing ? <div data-tempo-edit className="flex items-center rounded-md ring-1 ring-current"
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) finish(); }}
      onKeyDown={e => {
        if (e.key === 'Escape') { e.stopPropagation(); setValue(null); restoreFocus(); }
        if (e.key === 'Enter' && e.target === field.current) { e.preventDefault(); if (!invalid) { finish(); restoreFocus(); } }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); step(e.key === 'ArrowUp' ? 1 : -1); }
      }}>
      <button type="button" className="track-tool-button" aria-label="−1 BPM" onPointerDown={e => e.preventDefault()} onMouseDown={e => e.preventDefault()} onClick={() => step(-1)}>−</button>
      <input ref={field} autoFocus aria-label={t('trackQuarterTempo')} inputMode="decimal" aria-invalid={invalid}
        onFocus={e => e.target.select()} value={value} onChange={e => setValue(e.target.value)}
        className="w-14 bg-transparent text-center text-base outline-none sm:text-sm" /> BPM
      <button type="button" className="track-tool-button" aria-label="+1 BPM" onPointerDown={e => e.preventDefault()} onMouseDown={e => e.preventDefault()} onClick={() => step(1)}>+</button>
    </div> : <button type="button" data-tempo className="track-tool-button" disabled={!!reason} title={reason || t('trackQuarterTempo')}
      onClick={() => { editingMap.current = music; setPopup(null); setValue(String(music?.bpm)); }}>{dynamic ? t('trackMultiTempo') : (music?.bpm ?? '—') + ' BPM'}</button>}
    {reason && <button type="button" className="track-tool-button" aria-label={reason} onClick={() => setPopup(popup ? null : 'help')}><CircleHelp size={15}/></button>}
    {!editing && [false, true].map(redo => history?.(redo, true) &&
      <button type="button" className="track-tool-button" key={String(redo)} aria-label={t(redo ? 'trackRedo' : 'trackUndo')}
        onClick={() => { if (!history(redo)) setPopup('error'); else restoreFocus(); }}>{redo ? <Redo2 size={14}/> : <Undo2 size={14}/>}</button>)}
    {open && createPortal(<div ref={fly} className="music-fly fixed z-[100] max-h-[calc(100dvh-16px)] overflow-auto rounded-lg border p-1 text-sm shadow-lg">
      {popup === 'meter' || popup === 'custom' ? <>
        {music?.assumed && !control.overridden && <small>{t('trackMeterDefault')}</small>}
        {choices.map(s => <button type="button" key={s} aria-pressed={current === s} onClick={() => choose(s)}>{s}{current === s && <Check size={15}/>}</button>)}
        <button type="button" aria-pressed={!choices.includes(current ?? '')} onClick={() => setPopup('custom')}>{t('trackCustom')}</button>
        {control.overridden && music && <button type="button" data-reset-meter
          onClick={() => choose(music.meter.n + '/' + music.meter.d)}>{t('trackMeterReset')}</button>}
        {popup === 'custom' && <div className="border-t p-1">
          <div className="flex items-center gap-1">
            <input aria-label={t('trackNumerator')} inputMode="numeric" autoFocus onFocus={e => e.target.select()} value={num}
              onChange={e => setNum(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') choose(custom); }}/> /
            <select aria-label={t('trackDenominator')} value={den} onChange={e => setDen(e.target.value)}>{[2,4,8,16].map(d => <option key={d}>{d}</option>)}</select>
            <button type="button" disabled={!signature(custom)} aria-label={t('trackCustom')} onClick={() => choose(custom)}><Check size={15}/></button>
          </div><small>{t('trackNumeratorRange')}</small>
        </div>}
      </> : <div role="status" className="p-2">{popup === 'error' ? t('trackTempoError') : reason || t('trackTempoRange')}</div>}
    </div>, document.body)}
  </div>;
}
