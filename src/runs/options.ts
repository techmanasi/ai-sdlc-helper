// A run's own choices that must outlive a start, a restart and the browser that made them. They are kept in
// <git common dir>/sdlc-runs/options/<slug>.json: outside every worktree, so a choice made before the run's worktree
// exists still applies, and apart from the run records.
import fs from 'node:fs';
import path from 'node:path';
import { choicesIn, type RunChoices } from './choices.js';

export interface SavedRunOptions {
  /** Take the agent's suggested answers; absent means no choice was made and the environment decides. */
  autoAccept?: boolean;
  /** The agent, model and effort chosen for this run, as the variables the pipeline reads. */
  choices?: RunChoices;
}

export const runOptionsFile = (reg: string, slug: string): string => path.join(reg, 'options', `${slug}.json`);

/** The saved choices of <slug>, {} when none; throws when the file is there but cannot be read, so a choice is never dropped in silence. */
export function readRunOptions(reg: string, slug: string): SavedRunOptions {
  const file = runOptionsFile(reg, slug);
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    const choices = v?.choices && typeof v.choices === 'object' ? choicesIn(v.choices) : {};
    return {
      ...(typeof v?.autoAccept === 'boolean' ? { autoAccept: v.autoAccept } : {}),
      ...(Object.keys(choices).length ? { choices } : {}),
    };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error(`cannot read the saved run options ${file}: ${(e as Error).message}`);
  }
}

let writes = 0;

/** Saves what <options> sets, keeping the rest. Written beside and renamed over, so a pipeline reading meanwhile sees the old choice or the new one, never half a file. */
export function saveRunOptions(reg: string, slug: string, options: SavedRunOptions): void {
  const file = runOptionsFile(reg, slug);
  const next = { ...readRunOptions(reg, slug), ...options };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${writes++}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

export const dropRunOptions = (reg: string, slug: string): void => fs.rmSync(runOptionsFile(reg, slug), { force: true });
