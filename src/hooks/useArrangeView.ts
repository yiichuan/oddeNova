import { useCallback, useEffect, useRef, useState } from 'react';
import type { SectionLabel } from '../services/arrange-view';
import type { CodeView } from '../components/studio/CodeViewToggle';

/**
 * The arrange() version of the session's track view, swapped into the editor
 * on request: the editor shows it read-only and the transport plays it, while
 * the session keeps the track view (`trackCode`) — nothing here is saved or
 * given to the agent. Offered only for a complex enough arrangement.
 *
 * The view ends on its own when a turn starts, the session changes, or anything
 * else writes the editor.
 */
export interface ArrangeViewState {
  sessionId?: string;
  trackCode: string;
  code: string;
  /** Every version shown for this track code (unnamed, then named). */
  shown: string[];
}

export interface ArrangeViewOptions {
  sessionId?: string;
  /** The session's draft: the editor's code, unless the arrange view is showing. */
  trackCode: string;
  editorCode: string;
  /** The engine can evaluate and query patterns. */
  engineReady: boolean;
  /** Something else owns the editor right now (a turn, a preview, a replay). */
  busy: boolean;
  zh: boolean;
  isPlaying: boolean;
  setEditorCode: (code: string) => void;
  /** Hands the editor's code to the running transport without restarting it. */
  update: () => Promise<unknown>;
  /** Optional model call for section names; failures fall back to part1, part2… */
  chat?: (system: string, user: string) => Promise<string>;
}

const AVAILABILITY_DELAY_MS = 400;
const CACHE_LIMIT = 20;

type Runtime = {
  offersArrangeView: (code: string) => Promise<boolean>;
  buildArrangeView: (code: string, options: { zh?: boolean; labels?: SectionLabel[] }) => Promise<{ code: string; sections: import('../lib/arrangement-sections').InstrumentationSection[] } | null>;
  labelSections: typeof import('../lib/arrange-labels').labelSections;
};

// The builder pulls in the score model and the engine queries; load it on use.
let runtime: Promise<Runtime> | undefined;
const loadRuntime = () => {
  runtime ??= Promise.all([import('../services/arrange-view'), import('../lib/arrange-labels')])
    .then(([view, labels]) => ({ ...view, labelSections: labels.labelSections }));
  return runtime;
};

// Generated versions by track code: switching back and forth costs nothing.
const cache = new Map<string, string>();
const remember = (trackCode: string, code: string) => {
  cache.delete(trackCode);
  cache.set(trackCode, code);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
};

export function useArrangeView(options: ArrangeViewOptions) {
  const { sessionId, trackCode, editorCode, engineReady, busy, zh, isPlaying, setEditorCode, update, chat } = options;
  const [active, setActive] = useState<ArrangeViewState | null>(null);
  const [available, setAvailable] = useState<{ code: string; ok: boolean } | null>(null);
  const [pending, setPending] = useState(false);
  const activeRef = useRef<ArrangeViewState | null>(null);
  const playingRef = useRef(isPlaying);
  useEffect(() => { playingRef.current = isPlaying; }, [isPlaying]);
  const request = useRef(0);

  const show = useCallback((state: Omit<ArrangeViewState, 'shown'>) => {
    const previous = activeRef.current?.trackCode === state.trackCode ? activeRef.current.shown : [];
    const next = { ...state, shown: [...previous, state.code] };
    activeRef.current = next;
    setActive(next);
    setEditorCode(state.code);
    if (playingRef.current) void update();
  }, [setEditorCode, update]);

  const drop = useCallback(() => {
    request.current++;
    setPending(false);
    activeRef.current = null;
    setActive(null);
  }, []);

  const exit = useCallback(() => {
    const current = activeRef.current;
    drop();
    if (!current) return;
    setEditorCode(current.trackCode);
    if (playingRef.current) void update();
  }, [drop, setEditorCode, update]);

  // Is this track view complex enough to offer the switch?
  useEffect(() => {
    if (active || busy || !engineReady || !trackCode.trim()) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void loadRuntime()
        .then(({ offersArrangeView }) => offersArrangeView(trackCode))
        .then(ok => { if (!cancelled) setAvailable({ code: trackCode, ok }); })
        .catch(() => { if (!cancelled) setAvailable({ code: trackCode, ok: false }); });
    }, AVAILABILITY_DELAY_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [active, busy, engineReady, trackCode]);

  // The view ends when the editor is needed for something else: a turn or a
  // preview (busy), another session, or anything else writing the editor.
  // Cleared while rendering, from what is on screen.
  const stale = active !== null && (busy || active.sessionId !== sessionId
    || (editorCode !== active.trackCode && !active.shown.includes(editorCode)));
  if (stale) {
    setActive(null);
    setPending(false);
  }
  useEffect(() => { activeRef.current = active; }, [active]);
  const currentTrackCode = useCallback(() => activeRef.current?.trackCode, []);
  // A turn starting on top of the view gets the track view back in the editor.
  const showing = useRef<ArrangeViewState | null>(null);
  useEffect(() => {
    if (active) { showing.current = active; return; }
    const left = showing.current;
    showing.current = null;
    if (left && busy && editorCode !== left.trackCode && left.shown.includes(editorCode)) setEditorCode(left.trackCode);
  }, [active, busy, editorCode, setEditorCode]);

  const select = useCallback(async (view: CodeView) => {
    if (view === 'tracks') { exit(); return; }
    if (activeRef.current || pending) return;
    const ticket = ++request.current;
    const source = trackCode;
    const owner = sessionId;
    const cached = cache.get(source);
    if (cached) { show({ sessionId: owner, trackCode: source, code: cached }); return; }
    setPending(true);
    try {
      const { buildArrangeView, labelSections } = await loadRuntime();
      const plain = await buildArrangeView(source, { zh });
      if (ticket !== request.current) return;
      setPending(false);
      if (!plain) { setAvailable({ code: source, ok: false }); return; }
      show({ sessionId: owner, trackCode: source, code: plain.code });
      remember(source, plain.code);
      // Names arrive later; the music is the same either way.
      const labels = chat ? await labelSections(source, plain.sections, zh, chat) : undefined;
      if (!labels) return;
      const named = await buildArrangeView(source, { zh, labels });
      // Still showing this piece's arrange view (read through a function: the
      // ref changes across the awaits above).
      if (!named || ticket !== request.current || currentTrackCode() !== source) return;
      remember(source, named.code);
      show({ sessionId: owner, trackCode: source, code: named.code });
    } catch {
      if (ticket === request.current) setPending(false);
    }
  }, [chat, currentTrackCode, exit, pending, sessionId, show, trackCode, zh]);

  const offered = active !== null || (available?.code === trackCode && available.ok);
  return { active, available: offered, pending, select, exit };
}
