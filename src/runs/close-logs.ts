// Closes a run's own logs when its pipeline was killed before it could close them (Stop's SIGKILL after 10 s while a
// test run blocked it, a supervisor killed from outside): status.json would stay "running", the stage round would stay
// open, and the next start would record the previous one as still running.
import fs from 'node:fs';
import path from 'node:path';
import { keepError } from '../pipeline/errors.js';
import { alive, now } from './records.js';

/** The rows of attempts.jsonl this needs; unreadable lines are skipped. */
function rowsOf(file: string): Array<{ kind?: string; stage?: string }> {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const rows: Array<{ kind?: string; stage?: string }> = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* a torn line: not this run's last row */ }
  }
  return rows;
}

/**
 * When <dir>/<log>/status.json still says running, marks it failed (what the pipeline writes after a signal) with no
 * agent or step, and closes the latest start in attempts.jsonl: a `stopped` round for the stage it was in (unless that
 * round is already closed) and the `end` row. <reason> goes into the round, errors.log and run.out. Returns whether it
 * closed anything; a second call finds status.json closed and does nothing.
 */
export function closeRunLogs(dir: string, log: string, reason: string): boolean {
  const logs = path.join(dir, log);
  const statusFile = path.join(logs, 'status.json');
  let status: Record<string, unknown>;
  try { status = JSON.parse(fs.readFileSync(statusFile, 'utf8')); } catch { return false; }
  if (status.state !== 'running') return false;
  // A pipeline still alive closes its own logs (an orphan stops itself within seconds of its supervisor going).
  const pid = Number(status.pid);
  if (Number.isInteger(pid) && pid > 1 && alive(pid, typeof status.pid_start === 'string' ? status.pid_start : undefined)) return false;
  const stage = typeof status.stage === 'string' ? status.stage : '';
  const at = now();
  try {
    const next: Record<string, unknown> = { ...status, state: 'failed', agent: '', model: '', effort: '', attempt: '', updated: at };
    delete next.step;
    const tmp = `${statusFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(next)}\n`);
    fs.renameSync(tmp, statusFile);
  } catch (e) {
    keepError({ root: dir, log }, 'close status.json of a stopped run', (e as Error).message);
  }
  const attempts = path.join(logs, 'attempts.jsonl');
  const rows = rowsOf(attempts);
  const start = rows.map(r => r.kind).lastIndexOf('run');
  const since = start >= 0 ? rows.slice(start + 1) : rows;
  if (since.length && since[since.length - 1].kind !== 'end') {
    const lastStage = since.map(r => r.kind).lastIndexOf('stage');
    const lastRound = since.map(r => r.kind).lastIndexOf('round');
    const add: object[] = [];
    if (lastStage >= 0 && lastStage > lastRound) {
      add.push({ kind: 'round', at, stage: since[lastStage].stage || stage, cause: 'stopped', next: 'stop', error: reason.slice(0, 2000) });
    }
    add.push({ kind: 'end', at, state: 'failed', stage });
    try { fs.appendFileSync(attempts, add.map(r => `${JSON.stringify(r)}\n`).join('')); } catch (e) {
      keepError({ root: dir, log }, 'close attempts.jsonl of a stopped run', (e as Error).message);
    }
  }
  keepError({ root: dir, log }, 'run stopped before it closed its logs', reason);
  try { fs.appendFileSync(path.join(logs, 'run.out'), `${reason}\n`); } catch { /* no logs folder: nothing to append to */ }
  return true;
}
