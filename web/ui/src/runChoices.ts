// The run page and the choices kept with a run: the pickers show them, and clearing one says so to the server.

type Row = [string, string];

const CHOICE = /^(SDLC_FORCE_(AGENT|MODEL|EFFORT)|(AGENT|MODEL|EFFORT)_[A-Z0-9_]+)$/;
const groupOf = (key: string) => (key.startsWith('SDLC_FORCE_') ? 'FORCE' : key.replace(/^(AGENT|MODEL|EFFORT)_/, ''));

/** <rows> with the run's saved choices in place of what this browser held for the same stages. */
export function withSavedRows(rows: Row[], saved: Record<string, string> | undefined): Row[] {
  const entries = Object.entries(saved || {});
  if (!entries.length) return rows;
  const groups = new Set(entries.map(([k]) => groupOf(k)));
  const next: Row[] = [...rows.filter(([k]) => !(CHOICE.test(k.trim()) && groups.has(groupOf(k.trim())))), ...entries];
  return JSON.stringify([...next].sort()) === JSON.stringify([...rows].sort()) ? rows : next;
}

/** <rows> after Discard: the run's agent, model and effort go with it, or the next Start would send them again. */
export function withoutChoices(rows: Row[]): Row[] {
  return rows.filter(([k]) => !CHOICE.test(k.trim()));
}

/** <env> to send: a saved choice the pickers no longer hold is sent empty, so the server drops it. */
export function withCleared(env: Record<string, string>, saved: Record<string, string> | undefined): Record<string, string> {
  const cleared = Object.keys(saved || {}).filter(k => !(k in env)).map(k => [k, ''] as const);
  return cleared.length ? { ...env, ...Object.fromEntries(cleared) } : env;
}
