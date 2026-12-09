// A step's words, with "CI" linked to the run's checks, or the PR number to the PR (see stepWords.ts).
import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import { showsStepSync, stepLink, type StepUrls } from './stepWords';

/** Where step words link for the run on screen: `ci` (ciChecksUrl of its CI view) and `pr`. */
export const StepLinks = createContext<StepUrls>({});

const TITLE = { ci: 'Open the CI checks on GitHub', pr: 'Open the pull request on GitHub' } as const;

export function StepText({ id, text }: { id?: string; text: string }) {
  const link = stepLink(id, text, useContext(StepLinks));
  if (!link) return <>{text}</>;
  return <>{link.before}<a class="step-link" data-sdlc={`step-${link.to}-link`} href={link.url} target="_blank" rel="noopener noreferrer" title={TITLE[link.to]}>{link.word}</a>{link.after}</>;
}

/** The manual PR status sync of the run on screen, offered inside the CI step; null when there is no pull request. */
export const StepSyncAction = createContext<{ pr: string; busy: boolean; disabled: boolean; run(): void } | null>(null);

export function StepSync({ id, state }: { id?: string; state: string }) {
  const sync = useContext(StepSyncAction);
  if (!sync || !showsStepSync(id, state, sync.pr)) return null;
  return <button type="button" class="step-sync" data-sdlc="step-sync" disabled={sync.disabled} title="Ask GitHub now for the PR's state, its CI status and its review comments" onClick={sync.run}>{sync.busy ? 'Syncing…' : 'Sync'}</button>;
}
