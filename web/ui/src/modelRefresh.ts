/** The "Refresh models" button's state: idle, busy while the refetch runs, or the one-line error it ended with. */
export interface RefreshState {
  busy: boolean;
  error: string;
}

export const REFRESH_IDLE: RefreshState = { busy: false, error: '' };

/** Runs <refresh> and reports each state change to <set>. A failure becomes the state's error; it is never swallowed. */
export async function runRefresh(refresh: (() => Promise<void>) | undefined, set: (state: RefreshState) => void): Promise<void> {
  if (!refresh) return;
  set({ busy: true, error: '' });
  try {
    await refresh();
    set(REFRESH_IDLE);
  } catch (e) {
    const message = (e as Error)?.message || String(e);
    set({ busy: false, error: message.split('\n')[0] });
  }
}
