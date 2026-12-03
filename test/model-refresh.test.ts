import { describe, expect, it } from 'vitest';
import { REFRESH_IDLE, runRefresh, type RefreshState } from '../web/ui/src/modelRefresh.js';

describe('Refresh models button state', () => {
  it('is busy while the refetch runs and idle after', async () => {
    const seen: RefreshState[] = [];
    let release!: () => void;
    const pending = runRefresh(() => new Promise<void>(resolve => { release = resolve; }), s => seen.push(s));
    expect(seen).toEqual([{ busy: true, error: '' }]);
    release();
    await pending;
    expect(seen.at(-1)).toEqual(REFRESH_IDLE);
  });

  it('shows a failure as one line and is not busy afterwards', async () => {
    const seen: RefreshState[] = [];
    await runRefresh(async () => { throw new Error('HTTP 500\nstack detail'); }, s => seen.push(s));
    expect(seen.at(-1)).toEqual({ busy: false, error: 'HTTP 500' });
  });

  it('does nothing without a refresh callback', async () => {
    const seen: RefreshState[] = [];
    await runRefresh(undefined, s => seen.push(s));
    expect(seen).toEqual([]);
  });
});
