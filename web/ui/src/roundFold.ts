// Folding a round in a stage's rounds timeline: the arrow beside a round's title hides its steps, attempts and end
// card, so a stage that ran many rounds can show the current one and still keep the earlier ones a click away.

/** The rounds folded on the run page, by roundFoldKey. */
export type FoldedRounds = ReadonlySet<string>;

/** One round of one stage of one run: folding stays with that round when the page switches stage or run. */
export function roundFoldKey(slug: string, stage: string, round: number): string {
  return `${slug}\u0000${stage}\u0000${round}`;
}

/** The folded set with <key> folded when it was open, or opened when it was folded. */
export function toggleRoundFold(folded: FoldedRounds, key: string): Set<string> {
  const next = new Set(folded);
  if (next.has(key)) next.delete(key); else next.add(key);
  return next;
}

/** The arrow and the button's label: down (▾) while the round's steps show, right (▸) once they are hidden. */
export function roundFoldView(folded: boolean, round: number): { arrow: string; label: string } {
  return folded
    ? { arrow: '▸', label: `Show round ${round} steps` }
    : { arrow: '▾', label: `Hide round ${round} steps` };
}

/** The folded set with every one of <keys> folded (<fold> true) or opened. */
export function foldAll(folded: FoldedRounds, keys: readonly string[], fold: boolean): Set<string> {
  const next = new Set(folded);
  for (const k of keys) if (fold) next.add(k); else next.delete(k);
  return next;
}

/** The button beside round 1's arrow: Collapse all while any round shows its steps, Expand all once all are hidden. */
export function foldAllView(folded: FoldedRounds, keys: readonly string[]): { fold: boolean; label: string } {
  const all = keys.length > 0 && keys.every(k => folded.has(k));
  return all ? { fold: false, label: 'Expand all' } : { fold: true, label: 'Collapse all' };
}

/** The id of a round's section in a stage's rounds list, the target of its round link. */
export const roundSectionId = (stage: string, round: number): string => `round-${stage}-${round}`;

/**
 * The link to round <round> of <stage> on run <slug>. The query sits after the route, which the router ignores, so
 * following it changes no page: the run page scrolls to that round instead.
 */
export function roundHash(slug: string, stage: string, round: number): string {
  return `#/run/${encodeURIComponent(slug)}?round=${encodeURIComponent(stage)}-${round}`;
}

/** The stage and round a run page link names (see roundHash); null when it names none. */
export function roundFromHash(hash: string): { stage: string; round: number } | null {
  const query = hash.split('?')[1];
  const value = query ? new URLSearchParams(query).get('round') : null;
  const m = value ? /^([a-z][a-z-]*)-(\d+)$/.exec(value) : null;
  return m && Number(m[2]) >= 1 ? { stage: m[1], round: Number(m[2]) } : null;
}
