import { applyRunEvent } from './stream.js';
import type { RunView } from './api.js';

export function routeSlug(part: string | undefined): string | null {
  if (!part) return null;
  try { return decodeURIComponent(part); } catch { return null; }
}

export function runEventHandlers(update: (fn: (prev: RunView | null) => RunView | null) => void, report: (message: string) => void): Record<string, (data: any) => void> {
  return {
    problem: d => report(d.message),
    snapshot: d => update(p => applyRunEvent(p, 'snapshot', d)),
    run: d => update(p => applyRunEvent(p, 'run', d)),
    tail: d => update(p => applyRunEvent(p, 'tail', d)),
  };
}

export function previewRun(request: Promise<RunView>, update: (v: RunView) => void, report: (message: string) => void): Promise<void> {
  return request.then(update).catch(e => report((e as Error).message));
}
