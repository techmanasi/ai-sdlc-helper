// Plain text for the wait panel. Every word comes from the wait record: waited-so-far from wait.since only, no
// countdown, no rule text guessed from a status note. A reset time is shown only when the record has one.
import type { WaitView } from './api.js';

/** "Waiting for the usage limit to reset · resets 01:10" (no "resets" when the record has no parsed reset time). */
export function waitText(wait: WaitView | null | undefined): string {
  if (!wait || wait.reason !== 'usage-limit') return '';
  const base = 'Waiting for the usage limit to reset';
  if (!wait.until) return base;
  const at = new Date(wait.until);
  if (Number.isNaN(at.getTime())) return base;
  const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  return `${base} · resets ${time}`;
}

/** "Waited 12 min so far" / "Waited 1 h 05 min so far" / "Waited less than a minute so far" from wait.since. */
export function waitedText(wait: WaitView | null | undefined, now: number): string {
  if (!wait || wait.reason !== 'usage-limit' || !wait.since || !Number.isFinite(now)) return '';
  const since = new Date(wait.since).getTime();
  if (Number.isNaN(since)) return '';
  const diffMs = now - since;
  if (diffMs < 0) return '';
  if (diffMs < 60_000) return 'Waited less than a minute so far';
  const totalMin = Math.floor(diffMs / 60_000);
  if (totalMin < 60) return `Waited ${totalMin} min so far`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return `Waited ${hours} h ${String(mins).padStart(2, '0')} min so far`;
}
