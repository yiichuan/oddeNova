// Arrangement complexity: how many instrumentation sections a piece really
// plays, measured from its events rather than from how the code is written
// (plan §3.3). Above the threshold the agent must also write the section view.

/** An event's span in cycles. */
export interface SpanEvent { begin: number; end: number }

export interface InstrumentationSection {
  /** First cycle of the section (inclusive). */
  start: number;
  /** Cycle after the section (exclusive). */
  end: number;
  /** Tracks sounding in it, in track order. */
  tracks: string[];
}

/** Changes shorter than this many cycles are fills or brief drop-outs, not sections. */
export const MIN_SECTION_CYCLES = 4;
/** From this many instrumentation sections on, the section view is required. */
export const SECTION_VIEW_THRESHOLD = 3;
/**
 * How far a note may run past a section edge and still count as ending there:
 * the arrange view tolerates a trim this short (CUT_STUB in services/strudel.ts).
 */
const HELD_TOLERANCE = 1 / 64;

/**
 * Splits [0, cycles) wherever the set of sounding tracks changes. A track sounds
 * in a cycle when any of its events overlaps it; pauses shorter than `minCycles`
 * between two stretches count as sounding. Runs shorter than `minCycles`
 * are folded into the neighbour with the most similar tracks, and
 * neighbours that end up with the same tracks are merged. An edge that would
 * cut a held note is moved to the nearest cycle no note is held across (see
 * `snapToNotes`). Each section then lists every track sounding anywhere in it.
 */
export function instrumentationSections(
  events: Map<string, SpanEvent[]>,
  cycles: number,
  minCycles = MIN_SECTION_CYCLES,
): InstrumentationSection[] {
  const total = Math.max(0, Math.floor(cycles));
  if (!total) return [];
  const names = [...events.keys()];
  const active = Array.from({ length: total }, () => new Set<string>());
  for (const [name, list] of events) {
    for (const { begin, end } of list) {
      const first = Math.max(0, Math.floor(begin));
      // An event ending exactly on a cycle boundary does not sound in the next cycle.
      const last = Math.min(total - 1, Math.ceil(Math.max(end, begin + 1e-6)) - 1);
      for (let cycle = first; cycle <= last; cycle++) active[cycle].add(name);
    }
  }
  // A track that pauses for fewer than `minCycles` cycles between two stretches
  // is still part of the section (a chord it skips, a bar of rest): fill those
  // gaps so sections follow entrances and exits, not cycle-level flicker.
  const present = active.map(set => new Set(set));
  for (const name of names) {
    let last = -1;
    for (let cycle = 0; cycle < total; cycle++) {
      if (!active[cycle].has(name)) continue;
      if (last >= 0 && cycle - last - 1 > 0 && cycle - last - 1 < minCycles) {
        for (let gap = last + 1; gap < cycle; gap++) present[gap].add(name);
      }
      last = cycle;
    }
  }
  const key = (set: Set<string>) => names.filter(name => set.has(name)).join('\u0000');

  let runs: { start: number; end: number; key: string }[] = [];
  for (let cycle = 0; cycle < total; cycle++) {
    const k = key(present[cycle]);
    const last = runs.at(-1);
    if (last && last.key === k) last.end = cycle + 1;
    else runs.push({ start: cycle, end: cycle + 1, key: k });
  }

  // Fold short runs into a neighbour, shortest first, until every run is long
  // enough or only one is left.
  while (runs.length > 1) {
    let shortest = -1;
    for (let index = 0; index < runs.length; index++) {
      const length = runs[index].end - runs[index].start;
      if (length < minCycles && (shortest < 0 || length < runs[shortest].end - runs[shortest].start)) shortest = index;
    }
    if (shortest < 0) break;
    // Into the neighbour whose tracks differ least; ties go to the one after,
    // since an entrance usually opens a section rather than closing one.
    const difference = (a: string, b: string) => {
      const left = new Set(a ? a.split('\u0000') : []);
      const right = new Set(b ? b.split('\u0000') : []);
      let count = 0;
      left.forEach(name => { if (!right.has(name)) count++; });
      right.forEach(name => { if (!left.has(name)) count++; });
      return count;
    };
    const before = shortest > 0 ? difference(runs[shortest].key, runs[shortest - 1].key) : Infinity;
    const after = shortest < runs.length - 1 ? difference(runs[shortest].key, runs[shortest + 1].key) : Infinity;
    const into = before < after ? shortest - 1 : shortest + 1;
    const [low, high] = into < shortest ? [into, shortest] : [shortest, into];
    runs[into] = { start: runs[low].start, end: runs[high].end, key: runs[into].key };
    runs.splice(shortest, 1);
    // Merge neighbours that now carry the same tracks.
    runs = runs.reduce<typeof runs>((merged, run) => {
      const previous = merged.at(-1);
      if (previous && previous.key === run.key) previous.end = run.end;
      else merged.push({ ...run });
      return merged;
    }, []);
  }

  runs = snapToNotes(runs, events, minCycles);

  // A section lists every track that sounds anywhere in it, sparse hits included;
  // the folding above only decides where sections begin and end.
  return runs.map(run => {
    const sounding = new Set<string>();
    for (let cycle = run.start; cycle < run.end; cycle++) active[cycle].forEach(name => sounding.add(name));
    return { start: run.start, end: run.end, tracks: names.filter(name => sounding.has(name)) };
  });
}

/** Whether any event is held across `cycle`: it starts before and ends after it. */
function cutsANote(events: Map<string, SpanEvent[]>, cycle: number): boolean {
  for (const list of events.values()) {
    for (const { begin, end } of list) {
      if (begin < cycle - 1e-9 && end > cycle + HELD_TOLERANCE - 1e-9) return true;
    }
  }
  return false;
}

/**
 * The arrange view plays each section from its own start, so an edge in the
 * middle of a held note (a two-cycle chord, a four-cycle swell) would cut it and
 * strike it again. Moves each such edge to the nearest cycle that cuts no note,
 * keeping both sections at least `minCycles` long where it can (ties go
 * earlier); an edge with no such cycle between its neighbours stays put.
 */
function snapToNotes<Run extends { start: number; end: number }>(
  runs: Run[],
  events: Map<string, SpanEvent[]>,
  minCycles: number,
): Run[] {
  const snapped = runs.map(run => ({ ...run }));
  for (let index = 1; index < snapped.length; index++) {
    const edge = snapped[index].start;
    if (!cutsANote(events, edge)) continue;
    const low = snapped[index - 1].start;
    const high = snapped[index].end;
    const candidates: number[] = [];
    for (let cycle = low + 1; cycle < high; cycle++) {
      if (cycle !== edge && !cutsANote(events, cycle)) candidates.push(cycle);
    }
    const longEnough = (cycle: number) => cycle - low >= minCycles && high - cycle >= minCycles;
    const pool = candidates.some(longEnough) ? candidates.filter(longEnough) : candidates;
    const best = pool.reduce<number | undefined>(
      (chosen, cycle) => (chosen === undefined || Math.abs(cycle - edge) < Math.abs(chosen - edge) ? cycle : chosen),
      undefined,
    );
    if (best === undefined) continue;
    snapped[index - 1].end = best;
    snapped[index].start = best;
  }
  return snapped;
}
