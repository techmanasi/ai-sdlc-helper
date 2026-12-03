// The run page's auto-accept checkbox: the project's default (Settings, Run behaviour) and this run's own choice,
// an SDLC_AUTO_ACCEPT environment row. A row with a value wins over the default; without one the default applies.
import { RUN_ENV, type RunBehaviourSettings } from './runBehaviour.js';

/** The pipeline's reading of a SDLC_AUTO_ACCEPT value (src/pipeline/stages.ts isAutoAccept). */
const isOn = (value: string | undefined): boolean => !!value && value !== '0' && value.toLowerCase() !== 'false';

/** The server's view of the project's run behaviour, as far as auto-accept needs it. */
export interface AutoAcceptSource { saved: RunBehaviourSettings | null; envSet: Record<string, string> }

/** What a run with no choice of its own gets: the server's own environment, else the extra variable, else the setting. */
export function autoAcceptDefault({ saved, envSet }: AutoAcceptSource): boolean {
  const name = RUN_ENV.autoAccept;
  if (envSet[name] !== undefined) return isOn(envSet[name]);
  const extra = saved?.env?.[name];
  if (extra) return isOn(extra);
  return saved?.autoAccept === true;
}

export interface AutoAcceptState {
  checked: boolean;
  /** The row value for the user ticking (true) or clearing the box; '' removes the row and so follows the default. */
  valueFor(on: boolean): string;
  /** This run's entry in the "Run options" summary; '' when there is nothing to say. */
  summary: string;
  /** This run's choice differs from the project default. */
  overrides: boolean;
  /** Appended to the checkbox's label. */
  note: string;
}

/** The checkbox for this run's environment <env>; <def> is the project default, null while it is not known. */
export function autoAcceptState(env: Record<string, string>, def: boolean | null): AutoAcceptState {
  const own = env[RUN_ENV.autoAccept];
  const checked = own ? isOn(own) : def === true;
  const overrides = checked !== (def === true);
  return {
    checked,
    // With the default unknown, removing the row could mean either, so the choice is always written out.
    valueFor: on => (on === def ? '' : on ? '1' : '0'),
    summary: checked ? (def === true ? 'auto-accept (project default)' : 'auto-accept') : def === true ? 'auto-accept off' : '',
    overrides,
    note: def === true ? ' · on by project default' : '',
  };
}
