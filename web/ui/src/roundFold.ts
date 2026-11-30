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
