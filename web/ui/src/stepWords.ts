// Step words on the run screen: the labels come from the one step table (src/pipeline/steps.ts); this module adds the
// links a label carries, with no DOM, so tests can drive it.
import { stepLinkParts, type StepLinkTo } from 'ai-sdlc-helper/steps';

/** The CI fields a link needs: the Actions run once CI started one, else the PR and the commit it runs on. */
export interface CiLinkSource { runUrl?: string; pr?: string | null; sha?: string; state?: string }

const https = (u: string | null | undefined): u is string => !!u && /^https:\/\//.test(u);

/**
 * Where "CI" in a step links: the GitHub Actions run when CI started one; for a PR that conflicts with its base (GitHub
 * starts no CI for it) the PR itself, which shows the conflicts; else the commit's checks page (where a missing workflow
 * shows as no checks), else the PR's checks tab. Null when nothing is known yet.
 */
export function ciChecksUrl(ci: CiLinkSource | null | undefined): string | null {
  if (!ci) return null;
  if (https(ci.runUrl)) return ci.runUrl;
  const pr = https(ci.pr) ? ci.pr.replace(/\/+$/, '') : null;
  if (pr && /^conflicts/.test(ci.state || '')) return pr;
  const repo = pr && /^(https:\/\/[^/]+\/[^/]+\/[^/]+)\/pull\/\d+/.exec(pr)?.[1];
  if (repo && ci.sha && /^[0-9a-f]{7,40}$/i.test(ci.sha)) return `${repo}/commit/${ci.sha}/checks`;
  return pr && /\/pull\/\d+$/.test(pr) ? `${pr}/checks` : null;
}

/** The URLs step words link to, for the run on screen; null while unknown. */
export type StepUrls = Partial<Record<StepLinkTo, string | null>>;

/** The pull request's URL, when it is an https link to a PR. */
export const prUrl = (pr: string | null | undefined): string | null => (https(pr) && /\/pull\/\d+/.test(pr) ? pr : null);

/** <text> of step <id> cut around its linked word, with the URL; null when the step links nothing or no URL is known. */
export function stepLink(id: string | undefined, text: string, urls: StepUrls | null | undefined) {
  const parts = stepLinkParts(id, text);
  const url = parts ? urls?.[parts.to] : null;
  return parts && url ? { ...parts, url } : null;
}

/** The steps that wait on the pull request's CI: their pill carries a Sync button, once the step has started. */
const CI_STEPS = ['run-full-suite-in-ci', 'wait-for-ci'];
export const showsStepSync = (id: string | undefined, state: string, pr: string | null | undefined): boolean =>
  !!pr && !!id && CI_STEPS.includes(id) && state !== 'todo' && state !== 'plan';
