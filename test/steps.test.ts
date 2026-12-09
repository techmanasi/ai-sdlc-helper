import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PLANNED_STEPS, STAGE_STEPS, STEP_DEFS, agentStep, recordedStep, stepLinkParts, stepText } from '../src/pipeline/steps.js';
import { conflictingFiles } from '../src/pipeline/resolve-conflicts.js';
import { Git } from '../src/pipeline/git.js';
import { ciChecksUrl, prUrl, showsStepSync, stepLink } from '../web/ui/src/stepWords.js';
import { stepBanner } from '../web/ui/src/stages.js';
import { tmp } from './helpers.js';

describe('the one table of steps', () => {
  it('names every step by a slug, and every stage lists only known steps', () => {
    for (const id of Object.keys(STEP_DEFS)) expect(id).toMatch(/^[a-z]+(-[a-z]+)*$/);
    for (const ids of Object.values(STAGE_STEPS)) for (const id of ids) expect(STEP_DEFS).toHaveProperty(id);
  });

  it('turns an id into words; a detail follows the label, and the short form is for attempt pills', () => {
    expect(stepText({ id: 'run-full-suite-in-ci' })).toBe('Running the full suite in CI');
    expect(stepText({ id: 'run-full-suite-in-ci' }, 'short')).toBe('Full suite in CI');
    expect(stepText({ id: 'run-red-tests' })).toBe('Running the red tests');
    expect(stepText({ id: 'run-full-suite-locally' })).toBe('Running the full suite locally: CI has no workflow');
    expect(stepText({ id: 'push-with-lease', detail: '3 commits' })).toBe('Pushing with the lease: 3 commits');
    expect(stepText({ id: 'check-agent' }, 'short')).toBe('Checking the agent can run');
    expect(stepText({ id: 'from-a-newer-version', label: 'Words it carried' })).toBe('Words it carried');
    expect(stepText({ id: 'from-a-newer-version' })).toBe('from-a-newer-version');
  });

  it('marks the steps that run an agent', () => {
    expect(agentStep('implement')).toBe(true);
    expect(agentStep('check-agent')).toBe(true);
    expect(agentStep('resolve-pr-conflicts')).toBe(true);
    expect(agentStep('run-unit-tests')).toBe(false);
    expect(agentStep(undefined)).toBe(false);
  });

  it('cuts a label around the word CI for the steps that link it, and nowhere else', () => {
    expect(stepLinkParts('run-full-suite-in-ci', 'Running the full suite in CI'))
      .toEqual({ before: 'Running the full suite in ', word: 'CI', after: '', to: 'ci' });
    expect(stepLinkParts('run-full-suite-locally', 'Running the full suite locally: CI has no workflow'))
      .toEqual({ before: 'Running the full suite locally: ', word: 'CI', after: ' has no workflow', to: 'ci' });
    expect(stepLinkParts('run-unit-tests', 'Running the unit tests')).toBeNull();
    expect(stepLinkParts('run-full-suite-in-ci', 'no such word here')).toBeNull();
  });

  it('maps a record from before the ids by its stage, splitting the detail off its label', () => {
    expect(recordedStep('Implement', { key: 'agent', label: 'Implementing' })).toEqual({ id: 'implement' });
    expect(recordedStep('Spec', { key: 'agent' })).toEqual({ id: 'write-spec' });
    expect(recordedStep('Test repair', { key: 'precheck' })).toEqual({ id: 'check-claims-fail' });
    expect(recordedStep('Review', { key: 'review', label: 'Reviewing with the panel: 2 of 3' })).toEqual({ id: 'review', label: 'Reviewing with the panel: 2 of 3' });
    expect(recordedStep('Implement', { id: 'run-lint', detail: '' })).toEqual({ id: 'run-lint' });
    expect(recordedStep('Implement', {})).toBeUndefined();
  });

  it('keeps a step that runs only when needed out of the plan, but in its stage for the position', () => {
    expect(STAGE_STEPS.Implement).toContain('resolve-pr-conflicts');
    expect(PLANNED_STEPS.Implement).not.toContain('resolve-pr-conflicts');
    expect(PLANNED_STEPS.Implement).not.toContain('run-full-suite-locally');
    expect(PLANNED_STEPS.Implement).toContain('run-full-suite-in-ci');
    expect(PLANNED_STEPS.Spec).toEqual(STAGE_STEPS.Spec);
  });
});

describe('the run screen words for a step', () => {
  it('shows the label for the running step id, with its position', () => {
    const v = { state: 'running', stage: 'Implement', step: { i: 10, n: 12, id: 'run-full-suite-in-ci', started: '2026-11-30T10:00:00Z' } };
    expect(stepBanner(v)).toMatchObject({ id: 'run-full-suite-in-ci', label: 'Running the full suite in CI', position: 'step 10 of 12' });
  });

  it('links CI to the Actions run, else the commit checks, else the PR checks', () => {
    const pr = 'https://github.com/o/r/pull/198';
    expect(ciChecksUrl({ pr, sha: '28792d6', runUrl: 'https://github.com/o/r/actions/runs/42' })).toBe('https://github.com/o/r/actions/runs/42');
    expect(ciChecksUrl({ pr, sha: '28792d6' })).toBe('https://github.com/o/r/commit/28792d6/checks');
    expect(ciChecksUrl({ pr })).toBe('https://github.com/o/r/pull/198/checks');
    expect(ciChecksUrl({ pr: null, sha: 'abc1234' })).toBeNull();
    expect(ciChecksUrl({ pr: 'javascript:alert(1)', runUrl: 'http://x' })).toBeNull();
    expect(ciChecksUrl(null)).toBeNull();
  });

  it('links CI to the PR itself while the PR conflicts with its base (GitHub starts no CI for it)', () => {
    const pr = 'https://github.com/o/r/pull/198';
    expect(ciChecksUrl({ pr, sha: '28792d6', state: 'conflicts: resolving' })).toBe(pr);
    expect(ciChecksUrl({ pr, sha: '28792d6', state: 'conflicts (paused)' })).toBe(pr);
    expect(ciChecksUrl({ pr, sha: '28792d6', state: 'running' })).toBe('https://github.com/o/r/commit/28792d6/checks');
  });

  it('links the PR number of the conflicts step to the PR', () => {
    const pr = 'https://github.com/o/r/pull/198';
    expect(stepText({ id: 'resolve-pr-conflicts', detail: '#198' })).toBe('Resolving conflicts PR: #198');
    expect(stepLink('resolve-pr-conflicts', 'Resolving conflicts PR: #198', { pr }))
      .toMatchObject({ before: 'Resolving conflicts PR: ', word: '#198', after: '', url: pr, to: 'pr' });
    expect(stepLink('resolve-pr-conflicts', 'Resolving conflicts PR', { pr })).toBeNull();
    expect(stepLink('resolve-pr-conflicts', 'Resolving conflicts PR: #198', { ci: pr })).toBeNull();
    expect(prUrl('https://github.com/o/r/pull/198')).toBe(pr);
    expect(prUrl('javascript:alert(1)')).toBeNull();
  });

  it('links only when the step names CI and a URL is known', () => {
    const ci = 'https://github.com/o/r/actions/runs/1';
    expect(stepLink('run-full-suite-in-ci', 'Full suite in CI', { ci }))
      .toMatchObject({ before: 'Full suite in ', word: 'CI', url: ci });
    expect(stepLink('run-full-suite-in-ci', 'Full suite in CI', { ci: null })).toBeNull();
    expect(stepLink('run-lint', 'Lint', { ci })).toBeNull();
  });
});

describe('the files a PR conflicts in with its base', () => {
  it('lists them from a trial merge that leaves the checkout alone, and none for a clean merge', () => {
    const root = tmp('ai-sdlc-conflict-files-');
    const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    const write = (f: string, t: string) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); };
    write('src/a.ts', 'a\n'); write('src/b.ts', 'b\n'); write('c.md', 'c\n');
    git('add', '.'); git('commit', '-qm', 'one');
    git('checkout', '-qb', 'task');
    write('src/a.ts', 'task\n'); write('c.md', 'task\n');
    git('commit', '-qam', 'task');
    git('checkout', '-q', 'main');
    write('src/a.ts', 'main\n'); write('src/b.ts', 'main\n');
    git('commit', '-qam', 'main');
    git('checkout', '-q', 'task');
    const g = new Git(root, process.env);
    expect(conflictingFiles(g, 'HEAD', 'main')).toEqual(['src/a.ts']);
    expect(git('status', '--porcelain')).toBe('');
    expect(conflictingFiles(g, 'HEAD', 'HEAD~1')).toEqual([]);
    expect(conflictingFiles(g, 'HEAD', 'no-such-ref')).toBeNull();
  });
});

describe('the Sync button inside a CI step', () => {
  const pr = 'https://github.com/o/r/pull/7';
  it('is offered on a started CI step of a run with a pull request, and nowhere else', () => {
    for (const state of ['live', 'open', 'ok', 'done', 'bad', 'cut']) expect(showsStepSync('run-full-suite-in-ci', state, pr)).toBe(true);
    expect(showsStepSync('wait-for-ci', 'open', pr)).toBe(true);
    for (const state of ['todo', 'plan']) expect(showsStepSync('run-full-suite-in-ci', state, pr)).toBe(false);
    expect(showsStepSync('run-lint', 'open', pr)).toBe(false);
    expect(showsStepSync('run-full-suite-in-ci', 'open', null)).toBe(false);
  });
});
