// The agent, model and effort chosen for one run (New item, the run page, flags, the shell): kept with the run, so
// retry, resume and restart use them again until they are changed.
import { AGENT_STAGES } from '../pipeline/context.js';

export type RunChoices = Record<string, string>;

const KEYS = new Set([
  'SDLC_FORCE_AGENT', 'SDLC_FORCE_MODEL', 'SDLC_FORCE_EFFORT',
  ...AGENT_STAGES.flatMap(st => ['AGENT', 'MODEL', 'EFFORT'].map(kind => `${kind}_${st.toUpperCase().replace(/-/g, '_')}`)),
]);
/** Agent, model and effort of one stage (or the run-wide three) are one choice: a change replaces all of them. */
const groupOf = (key: string) => (key.startsWith('SDLC_FORCE_') ? 'FORCE' : key.replace(/^(AGENT|MODEL|EFFORT)_/, ''));

/** The choices <env> carries; an empty value counts, as it takes an earlier choice back. */
export function choicesIn(env: Record<string, string | undefined>): RunChoices {
  return Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => KEYS.has(e[0]) && typeof e[1] === 'string'));
}

/** <saved> with <asked> on top. */
export function mergeChoices(saved: RunChoices = {}, asked: RunChoices = {}): RunChoices {
  const touched = new Set(Object.keys(asked).map(groupOf));
  return Object.fromEntries([
    ...Object.entries(saved).filter(([k]) => !touched.has(groupOf(k))),
    ...Object.entries(asked).filter(([, v]) => v !== ''),
  ]);
}
