// A step's words, with "CI" linked to the run's checks, or the PR number to the PR (see stepWords.ts).
import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import { stepLink, type StepUrls } from './stepWords';

/** Where step words link for the run on screen: `ci` (ciChecksUrl of its CI view) and `pr`. */
export const StepLinks = createContext<StepUrls>({});

const TITLE = { ci: 'Open the CI checks on GitHub', pr: 'Open the pull request on GitHub' } as const;

export function StepText({ id, text }: { id?: string; text: string }) {
  const link = stepLink(id, text, useContext(StepLinks));
  if (!link) return <>{text}</>;
  return <>{link.before}<a class="step-link" data-sdlc={`step-${link.to}-link`} href={link.url} target="_blank" rel="noopener noreferrer" title={TITLE[link.to]}>{link.word}</a>{link.after}</>;
}
