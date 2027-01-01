import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SectionLabel } from '../services/arrange-view';
import type { CodeView } from '../components/studio/CodeViewToggle';

/** A projection of one editor revision. Never put this text into the REPL. */
interface Owner {
  sessionId?: string;
  trackCode: string;
  editRevision: number;
  zh: boolean;
}
interface Projection extends Owner {
  code: string;
  failed: boolean;
  refreshing: boolean;
}

export interface ArrangeViewOptions {
  sessionId?: string;
  trackCode: string;
  editorCode: string;
  editRevision?: number;
  engineReady: boolean;
  busy: boolean;
  zh: boolean;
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
  const { sessionId, trackCode, editorCode, engineReady, busy, zh, editRevision = 0 } = options;
  const [projection, setProjection] = useState<Projection | null>(null);
  const [available, setAvailable] = useState<{ code: string; ok: boolean } | null>(null);
  const request = useRef(0);
  const chatRef = useRef(options.chat);
  useLayoutEffect(() => { chatRef.current = options.chat; });

  const exit = useCallback(() => {
    request.current++;
    setProjection(null);
  }, []);

  const generate = useCallback(async (refreshing: boolean) => {
    if (busy || editorCode !== trackCode) return;
    const ticket = ++request.current;
    const key = JSON.stringify([zh, trackCode]);
    const cached = cache.get(key);
    const owner = { sessionId, trackCode, editRevision, zh, refreshing };
    setProjection({ ...owner, code: cached ?? '', failed: false });
    if (cached) return;
    const chat = chatRef.current;
    let published = false;
    try {
      const { buildArrangeView, labelSections } = await loadRuntime();
      if (ticket !== request.current) return;
      const plain = await buildArrangeView(trackCode, { zh });
      if (ticket !== request.current) return;
      if (!plain) {
        setProjection({ ...owner, code: '', failed: true });
        return;
      }
      remember(key, plain.code);
      published = true;
      setProjection({ ...owner, code: plain.code, failed: false });
      if (!chat) return;
      const labels = await labelSections(trackCode, plain.sections, zh, chat);
      if (!labels || ticket !== request.current) return;
      const named = await buildArrangeView(trackCode, { zh, labels });
      if (!named || ticket !== request.current) return;
      remember(key, named.code);
      setProjection({ ...owner, code: named.code, failed: false });
    } catch {
      // Naming is optional. A validated plain projection remains usable.
      if (!published && ticket === request.current) setProjection({ ...owner, code: '', failed: true });
    }
  }, [busy, editorCode, trackCode, sessionId, editRevision, zh]);

  // Only confirmed track transactions may carry the reading across a source
  // change. A new session, preview or ordinary edit relinquishes ownership.
  const current = projection && !busy && projection.sessionId === sessionId && editorCode === trackCode
    ? projection : null;
  const refresh = current && (current.editRevision !== editRevision || current.zh !== zh);
  const valid = current && current.trackCode === trackCode && !refresh ? current : null;
  if (projection && !valid && !refresh) setProjection(null);
  useLayoutEffect(() => {
    if (!projection || refresh) {
      const ticket = ++request.current;
      if (refresh) void Promise.resolve().then(() => {
        if (ticket === request.current) return generate(true);
      });
    }
  }, [projection, refresh, generate]);
  useLayoutEffect(() => () => { request.current++; }, []);

  // Is this track view complex enough to offer the switch?
  useEffect(() => {
    if (projection || busy || !engineReady || !trackCode.trim()) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void loadRuntime()
        .then(({ offersArrangeView }) => offersArrangeView(trackCode))
        .then(ok => { if (!cancelled) setAvailable({ code: trackCode, ok }); })
        .catch(() => { if (!cancelled) setAvailable({ code: trackCode, ok: false }); });
    }, AVAILABILITY_DELAY_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [projection, busy, engineReady, trackCode]);


  const select = useCallback(async (view: CodeView) => {
    if (view === 'tracks') exit();
    else if (!projection) await generate(false);
  }, [exit, generate, projection]);
  const retry = useCallback(() => generate(Boolean(valid?.refreshing)), [generate, valid]);
  const active = refresh && current ? { ...current, code: '', failed: false, refreshing: true } : valid;
  return {
    active,
    available: Boolean(active || (available?.code === trackCode && available.ok)),
    pending: Boolean(active && !active.code && !active.failed),
    select, exit, retry,
  };
}
