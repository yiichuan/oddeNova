import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { useStrudel } from '../hooks/useStrudel';
import type { SearchCatalog, SampleVariant } from '../lib/sample-search';
import type { SampleGenres } from '../lib/sample-guide';
import type { StylePick } from './genre-annotation';
import { genreLabels } from './catalog';
import { passageCode, STYLE_PASSAGES, stylePage, type PassageRole, type StylePassage } from './style-passages';

type Genres = Record<string, SampleGenres[string]>;


/** A checkbox change not yet saved, keyed by role and sound. */
interface PendingPick {
  role: PassageRole;
  candidate: Candidate;
  selected: boolean;
}
const pendingKey = (role: PassageRole, sound: string) => `${role.id}|${sound}`;

/** One sound to audition: every file of `key:index` (a multi-sampled instrument has one per pitch). */
interface Candidate {
  key: string;
  index: number;
  sound: string;
  variants: SampleVariant[];
}

function candidatesFor(catalog: SearchCatalog, keys: readonly string[]): Candidate[] {
  return keys.flatMap(key => {
    const sample = catalog.samples.find(item => item.key === key);
    if (!sample) return [];
    const byIndex = new Map<number, SampleVariant[]>();
    for (const variant of sample.variants) byIndex.set(variant.index, [...byIndex.get(variant.index) ?? [], variant]);
    return [...byIndex].sort(([a], [b]) => a - b)
      .map(([index, variants]) => ({ key, index, sound: `${key}:${index}`, variants }));
  });
}

/** How the style currently marks this sound: a pick made here, a model guess, or nothing. */
function styleMark(candidate: Candidate, style: string, genres: Genres | null) {
  const entries = candidate.variants.flatMap(variant => {
    const annotation = genres?.[variant.id];
    return annotation && annotation.sha256 === variant.sha256 ? annotation.styles.filter(item => item.id === style) : [];
  });
  const expert = entries.find(item => item.source === 'expert');
  return expert ? { kind: 'expert' as const, role: expert.role } : entries[0] ? { kind: 'model' as const, role: entries[0].role } : null;
}

function RoleCard({ role, passage, catalog, genres, sound, muted, onSound, onMute, onSolo, onPick, pending, saving }: {
  role: PassageRole;
  passage: StylePassage;
  catalog: SearchCatalog;
  genres: Genres | null;
  sound: string;
  muted: boolean;
  onSound: (sound: string) => void;
  onMute: () => void;
  onSolo: () => void;
  onPick: (candidate: Candidate, selected: boolean) => void;
  pending: ReadonlyMap<string, PendingPick>;
  saving: boolean;
}) {
  const [extra, setExtra] = useState<string[]>([]);
  const [adding, setAdding] = useState('');
  const keys = useMemo(() => [...new Set([...role.candidates, ...extra])], [role.candidates, extra]);
  const candidates = useMemo(() => candidatesFor(catalog, keys), [catalog, keys]);
  const known = catalog.samples.some(sample => sample.key === adding.trim());
  return <section className="sl-role" data-muted={muted || undefined} aria-labelledby={`sl-role-${role.id}`}>
    <header className="sl-role-heading">
      <div>
        <h3 id={`sl-role-${role.id}`}>{role.instrument}</h3>
        <p className="sl-note">声部 {role.id} · 正在用 <code>{sound}</code></p>
      </div>
      <div className="sl-role-actions">
        <button type="button" aria-pressed={muted} onClick={onMute}>{muted ? '已静音' : '静音'}</button>
        <button type="button" onClick={onSolo}>只听这件</button>
      </div>
    </header>
    <ul className="sl-candidates">
      {candidates.map(candidate => {
        const mark = styleMark(candidate, passage.style, genres);
        const change = pending.get(pendingKey(role, candidate.sound));
        const description = candidate.variants[0]?.soundDescription?.text;
        return <li key={candidate.sound} data-current={candidate.sound === sound || undefined}>
          <label className="sl-candidate-use">
            <input type="radio" name={`sound-${role.id}`} checked={candidate.sound === sound}
              onChange={() => onSound(candidate.sound)} />
            <code>{candidate.sound}</code>
            {candidate.variants.length > 1 && <span className="sl-note">{candidate.variants.length} 个音高</span>}
          </label>
          {description && <p className="sl-note sl-candidate-description">{description}</p>}
          <label className="sl-candidate-pick">
            <input type="checkbox" checked={change ? change.selected : Boolean(mark)} disabled={saving}
              onChange={event => onPick(candidate, event.target.checked)} />
            <span>标为{genreLabels.get(passage.style)?.split(' / ')[0] ?? passage.style}的{role.instrument}</span>
            {change && <span className="sl-status sl-unsaved">{change.selected ? '待保存 · 标注' : '待保存 · 取消'}</span>}
            {!change && mark && <span className={`sl-status sl-${mark.kind === 'expert' ? 'expert_confirmed' : 'model_initial'}`}>
              {mark.kind === 'expert' ? '人工选定' : `模型初标 · ${mark.role}`}
            </span>}
          </label>
        </li>;
      })}
    </ul>
    <form className="sl-candidate-add" onSubmit={event => {
      event.preventDefault();
      if (!known) return;
      setExtra(previous => [...previous, adding.trim()]);
      setAdding('');
    }}>
      <input list="sl-sample-keys" value={adding} placeholder="加入其他音色，如 gm_clavinet"
        aria-label={`为${role.instrument}加入其他音色`} onChange={event => setAdding(event.target.value)} />
      <button type="submit" disabled={!known}>加入候选</button>
    </form>
  </section>;
}

export function StyleAudition({ catalog, genres, onGenres, onDirty }: {
  catalog: SearchCatalog;
  genres: Genres | null;
  onGenres: (update: Record<string, SampleGenres[string] | null>) => void;
  /** Whether there are picks not yet saved, so the page can confirm before leaving this view. */
  onDirty?: (dirty: boolean) => void;
}) {
  const [style, setStyle] = useState(STYLE_PASSAGES[0].style);
  const passage = STYLE_PASSAGES.find(item => item.style === style) ?? STYLE_PASSAGES[0];
  const [sounds, setSounds] = useState<Record<string, string>>({});
  const [muted, setMuted] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<ReadonlyMap<string, PendingPick>>(new Map());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const strudel = useStrudel();
  const { setRoot, play, stop, isPlaying, engineReady } = strudel;
  const connectEngine = useCallback((node: HTMLDivElement | null) => { if (node) setRoot(node); }, [setRoot]);
  const code = useMemo(() => passageCode(passage, sounds, muted), [passage, sounds, muted]);

  // Swapping a sound while the passage plays re-evaluates it in place, so the change is heard on the next cycle.
  const playing = useRef(false);
  playing.current = isPlaying;
  useEffect(() => {
    if (playing.current) void play(code, 'manual');
  }, [code, play]);
  useEffect(() => () => stop(), [stop]);

  // Ticking a box only records the change; nothing reaches genres.json until 保存. Saving writes
  // every change at once and reloads the page (the dev server reloads it too, since the file
  // under public/ changed). Leaving with unsaved changes asks first.
  const leaving = useRef({ dirty: false, saving: false });
  leaving.current.dirty = pending.size > 0;
  useEffect(() => { onDirty?.(pending.size > 0); }, [pending.size, onDirty]);
  useEffect(() => () => onDirty?.(false), [onDirty]);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (!leaving.current.dirty || leaving.current.saving) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, []);

  function pick(role: PassageRole, candidate: Candidate, selected: boolean) {
    const key = pendingKey(role, candidate.sound);
    const saved = Boolean(styleMark(candidate, passage.style, genres));
    setPending(previous => {
      const next = new Map(previous);
      if (selected === saved) next.delete(key);
      else next.set(key, { role, candidate, selected });
      return next;
    });
  }

  async function save() {
    if (!pending.size) return;
    setSaving(true);
    setError('');
    leaving.current.saving = true;
    const picks: StylePick[] = [...pending.values()].map(({ role, candidate, selected }) => ({
      style: passage.style, role: role.instrument, key: candidate.key, index: candidate.index, selected,
      reason: `人工试听：在「${passage.title}」中作为${role.instrument}`,
    }));
    try {
      const response = await fetch('/api/local/sample-annotations/style-pick', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ picks }),
      });
      const data = await response.json() as Record<string, SampleGenres[string] | null> & { error?: string };
      if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : '保存失败');
      onGenres(data);
      setPending(new Map());
      leaving.current.dirty = false;
      stop();
      stylePage.reload();
    } catch (reason) {
      leaving.current.saving = false;
      setSaving(false);
      setError(`${reason instanceof Error ? reason.message : '保存失败'}，修改未保存，请重试。`);
    }
  }

  function discard() {
    if (pending.size && !window.confirm(`放弃 ${pending.size} 项未保存的标注修改？`)) return false;
    setPending(new Map());
    return true;
  }

  return <div className="sl-audition">
    <div className="sl-audio-engine" ref={connectEngine} aria-hidden="true" />
    <datalist id="sl-sample-keys">{catalog.samples.map(sample => <option key={sample.key} value={sample.key} />)}</datalist>
    <section className="sl-tools sl-audition-bar" aria-label="代表段落">
      <label className="sl-filter">
        <span>曲风</span>
        <select value={style} disabled={saving} onChange={event => {
          if (!discard()) return;
          stop(); setStyle(event.target.value); setSounds({}); setMuted(new Set());
        }}>
          {STYLE_PASSAGES.map(item => <option key={item.style} value={item.style}>{genreLabels.get(item.style) ?? item.style}</option>)}
        </select>
      </label>
      <div className="sl-audition-title">
        <h2>{passage.title} <small>{passage.bpm} BPM</small></h2>
        <p className="sl-note">{passage.notes}</p>
      </div>
      <div className="sl-role-actions">
        <button type="button" className="sl-play" disabled={!engineReady}
          onClick={() => { if (isPlaying) stop(); else void play(code, 'manual'); }}>
          {isPlaying ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
          {!engineReady ? '音频引擎加载中…' : isPlaying ? '停止' : '播放段落'}
        </button>
        {muted.size > 0 && <button type="button" onClick={() => setMuted(new Set())}>全部声部</button>}
      </div>
    </section>
    {pending.size > 0 && <div className="sl-save-bar" role="status">
      <span>{pending.size} 项标注修改未保存</span>
      <button type="button" disabled={saving} onClick={() => discard()}>放弃修改</button>
      <button type="button" className="sl-primary" disabled={saving} onClick={() => void save()}>
        {saving ? '保存中…' : `保存（${pending.size} 项）`}
      </button>
    </div>}
    {error && <p className="sl-preview-error" role="alert">{error}</p>}
    {strudel.error && <p className="sl-preview-error" role="alert">{strudel.error}</p>}
    <p className="sl-note sl-audition-help">逐件换音色，在段落里听；勾选或取消先记为待保存，点「保存」后一次写进 genres.json 并刷新页面；没保存的修改不会生效。勾选的变体成为这个曲风里该乐器的人工推荐，替换同一变体上的模型初标；取消勾选会去掉该变体上这个曲风的所有标注。</p>
    <div className="sl-roles sl-scroll">
      {passage.roles.map(role => <RoleCard key={passage.style + role.id} role={role} passage={passage} catalog={catalog}
        genres={genres} sound={sounds[role.id] ?? role.initial} muted={muted.has(role.id)} pending={pending} saving={saving}
        onSound={sound => setSounds(previous => ({ ...previous, [role.id]: sound }))}
        onMute={() => setMuted(previous => {
          const next = new Set(previous);
          if (!next.delete(role.id)) next.add(role.id);
          return next;
        })}
        onSolo={() => setMuted(new Set(passage.roles.filter(item => item.id !== role.id).map(item => item.id)))}
        onPick={(candidate, selected) => pick(role, candidate, selected)} />)}
    </div>
  </div>;
}
