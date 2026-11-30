import { describe, expect, it } from 'vitest';
import { roundFoldKey, roundFoldView, toggleRoundFold } from '../web/ui/src/roundFold.js';

describe('folding a round in the rounds timeline', () => {
  it('shows a down arrow while the steps show and a right arrow once they are hidden', () => {
    expect(roundFoldView(false, 3)).toEqual({ arrow: '▾', label: 'Hide round 3 steps' });
    expect(roundFoldView(true, 3)).toEqual({ arrow: '▸', label: 'Show round 3 steps' });
  });

  it('a click folds an open round and opens a folded one, leaving the others as they were', () => {
    const r1 = roundFoldKey('run-a', 'implement', 1);
    const r2 = roundFoldKey('run-a', 'implement', 2);
    const once = toggleRoundFold(new Set(), r1);
    expect([...once]).toEqual([r1]);
    const both = toggleRoundFold(once, r2);
    expect(both.has(r1) && both.has(r2)).toBe(true);
    const again = toggleRoundFold(both, r1);
    expect([...again]).toEqual([r2]);
    expect(once.has(r1)).toBe(true); // the earlier set is not changed
  });

  it('keeps a fold to its own run, stage and round', () => {
    const keys = new Set([
      roundFoldKey('run-a', 'implement', 1), roundFoldKey('run-a', 'implement', 2),
      roundFoldKey('run-a', 'review', 1), roundFoldKey('run-b', 'implement', 1),
    ]);
    expect(keys.size).toBe(4);
  });
});
