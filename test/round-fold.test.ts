import { describe, expect, it } from 'vitest';
import { foldAll, foldAllView, roundFoldKey, roundFoldView, roundFromHash, roundHash, roundSectionId, toggleRoundFold } from '../web/ui/src/roundFold.js';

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

describe('collapse all and round links', () => {
  const keys = [1, 2, 3].map(n => roundFoldKey('run-a', 'implement', n));
  it('collapses every round of the stage, then offers to expand them all, leaving other stages alone', () => {
    const other = roundFoldKey('run-a', 'plan', 1);
    expect(foldAllView(new Set([keys[0]]), keys)).toEqual({ fold: true, label: 'Collapse all' });
    const all = foldAll(new Set([other]), keys, true);
    expect([...all].sort()).toEqual([...keys, other].sort());
    expect(foldAllView(all, keys)).toEqual({ fold: false, label: 'Expand all' });
    expect([...foldAll(all, keys, false)]).toEqual([other]);
  });
  it('links a round under the run route, and reads it back; anything else names no round', () => {
    expect(roundHash('fix-loop', 'implement', 14)).toBe('#/run/fix-loop?round=implement-14');
    expect(roundFromHash('#/run/fix-loop?round=implement-14')).toEqual({ stage: 'implement', round: 14 });
    expect(roundFromHash('#/run/fix-loop?round=red-tests-2')).toEqual({ stage: 'red-tests', round: 2 });
    expect(roundFromHash('#/run/fix-loop')).toBeNull();
    expect(roundFromHash('#/run/fix-loop?round=implement-0')).toBeNull();
    expect(roundFromHash('#/run/fix-loop?round=<b>-1')).toBeNull();
    expect(roundSectionId('implement', 3)).toBe('round-implement-3');
  });
});
