import { describe, expect, test } from 'vitest';
import type { RunView } from '../web/ui/src/api.js';
import {
  billingUrlOf, errorDetailsOf, isResumeCommand, recoveryCliLine, recoveryOptions, restartsOnly, stopCard, timeoutOf, unansweredQuestions, wayOn, wayOnStage,
  type RecoveryOption,
} from '../web/ui/src/recovery.js';
import { stopKind } from '../web/ui/src/stopKind.js';

/** A run view with only what the recovery reads; the rest of the record does not matter here. */
function view(over: Partial<RunView> = {}): RunView {
  return {
    slug: 'item', state: 'failed', stage: 'Implement', agent: '', model: '', effort: '', models: {},
    attempt: '', note: '', agentStarted: '', runStarted: '', updated: '', record: null, dir: null, worktree: null,
    branch: 'sdlc/item', base: 'main', message: '', questions: [], permissions: [], deniedPermissions: [],
    tests: null, stageFiles: {}, changes: null, tail: [], docs: [], discarded: '', resumeFrom: 'implement',
    handoff: null, redCommit: '1c3b784', gitAgeMs: null, attempts: [], stepPlan: {},
    ...over,
  } as RunView;
}

const by = (options: RecoveryOption[]) => Object.fromEntries(options.map(o => [o.id, o]));
const ids = (options: RecoveryOption[]) => options.map(o => o.id);
const kindOf = (v: RunView) => stopKind(v)?.kind ?? null;

describe('recoveryOptions — options match the recorded stop', () => {
  test('account / usage limit: top up and retry, switch model, and a confirmed bailout', () => {
    const v = view({
      recovery: {
        stage: 'Implement', kind: 'account',
        diagnosis: "Agent 'impl-1' reached quota or rate limit: Insufficient balance. Top up at https://opencode.ai/console/billing?credits=1",
      },
    });
    const o = by(recoveryOptions(kindOf(v), v));
    expect(ids(recoveryOptions(kindOf(v), v))).toEqual(['top-up', 'resume', 'switch-model', 'resume-at']);
    expect(o['top-up']).toMatchObject({ action: 'top-up', label: 'Open billing', stage: 'implement' });
    expect(o['top-up'].detail).toContain('retry is a separate press');
    expect(o['top-up'].billingUrl).toBe('https://opencode.ai/console/billing?credits=1');
    expect(o.resume).toMatchObject({ action: 'resume', label: 'Retry Implement', stage: 'implement' });
    expect(o['switch-model']).toMatchObject({ action: 'switch-model', stage: 'implement' });
    expect(o['resume-at']).toMatchObject({ action: 'resume-at', label: 'Resume at Review', stage: 'review', confirm: true });
  });

  test('waiting: no billing link recorded, so no Open billing; retry and switch model stay', () => {
    const v = view({ state: 'paused', note: 'usage limit, resets 1:10am', recovery: { stage: 'Implement', diagnosis: 'waiting for the limit' } });
    expect(ids(recoveryOptions(kindOf(v), v))).not.toContain('top-up');
    expect(ids(recoveryOptions(kindOf(v), v))).toContain('switch-model');
  });

  test('test failure: no Top up, no model switch; no bailout when resume.ts allows no later stage', () => {
    const v = view({
      tests: { passed: 8, failed: 2, skipped: 0, total: 10 },
      recovery: { stage: 'Implement', diagnosis: 'Implement failed: 2 tests failing' },
      redCommit: '',
    });
    expect(kindOf(v)).toBe('stage-check');
    const o = recoveryOptions(kindOf(v), v);
    expect(ids(o)).toEqual(['resume']);
    // Without a red-tests commit resume.ts refuses Implement, so only an earlier stage can be resumed.
    expect(o[0]).toMatchObject({ action: 'resume', label: 'Resume from Spec' });
    expect(by(o)['top-up']).toBeUndefined();
    expect(by(o)['resume-at']).toBeUndefined();
  });

  test('test failure with a red-tests commit allows a later stage, still no Top up', () => {
    const v = view({ tests: { passed: 8, failed: 2, skipped: 0, total: 10 }, recovery: { stage: 'Implement', diagnosis: '2 tests failing' } });
    const o = recoveryOptions(kindOf(v), v);
    expect(ids(o)).toEqual(['resume', 'resume-at']);
    expect(by(o)['top-up']).toBeUndefined();
  });

  test('agent error: retry and switch model, no Top up', () => {
    const v = view({ recovery: { stage: 'Implement', kind: 'process', diagnosis: "Agent 'impl-1' crashed or failed: exit 1" } });
    expect(kindOf(v)).toBe('process');
    const o = recoveryOptions(kindOf(v), v);
    expect(ids(o)).toEqual(['resume', 'switch-model', 'resume-at']);
    expect(by(o)['top-up']).toBeUndefined();
  });

  test('merge conflict: resume from the stage, no Top up and no later stage after Resolve conflicts', () => {
    const v = view({
      recovery: { stage: 'Resolve conflicts', diagnosis: 'Resolve conflicts stopped before pushing; the branch is back where it was.' },
      resumeFrom: 'resolve-conflicts',
    });
    expect(kindOf(v)).toBe('repository');
    const o = recoveryOptions(kindOf(v), v);
    expect(ids(o)).toEqual(['resume']);
    expect(o[0]).toMatchObject({ action: 'resume', label: 'Resume from Resolve conflicts', stage: 'resolve-conflicts' });
    expect(by(o)['top-up']).toBeUndefined();
  });

  test('a paused run with no recorded error is left to its own questions and permission controls', () => {
    expect(recoveryOptions('questions', view({ state: 'paused' }))).toEqual([]);
    expect(recoveryOptions('permission', view({ state: 'paused' }))).toEqual([]);
    expect(recoveryOptions(null, view())).toEqual([]);
    expect(recoveryOptions('waiting', view({ state: 'paused' }))).toEqual([]);
  });
});

describe('the record behind the disclosure, the reviewers and the CLI line', () => {
  test('the error details come from the recorded attempt, with its log as the source', () => {
    const v = view({
      attempts: [{ at: '', stage: 'implement', agent: 'impl-1', durationSec: null, exitCode: 1, responseChars: 0, turns: null, tokens: null, denied: [], filesChanged: [], warnings: [], error: 'Insufficient balance', log: 'impl-1.err' }],
    });
    expect(errorDetailsOf(v)).toEqual({ text: 'Insufficient balance', source: 'logs/impl-1.err' });
    expect(billingUrlOf(view({ recovery: { stage: 'Implement', diagnosis: 'No link here' } }))).toBe('');
  });

  test('the copied CLI line names the slug and the stage', () => {
    expect(recoveryCliLine('item', 'review')).toBe('ai-sdlc-helper start item --from review');
    expect(recoveryCliLine('item', '')).toBe('ai-sdlc-helper start item');
  });
});

describe('the one way on', () => {
  const opt = (action: RecoveryOption['action'], label: string): RecoveryOption => ({ id: action, label, action, stage: 'implement' });
  const auto = { autoAction: { label: 'Retry Implement stage', command: 'ai-sdlc-helper pipeline item --from implement' } } as unknown as RunView['recovery'];
  test('a top-up comes first, then the recommended fix, then a retry; skipping ahead is never the button', () => {
    expect(wayOn([opt('resume', 'Retry Implement'), opt('top-up', 'Open billing')], auto, 'failed')).toMatchObject({ from: 'option', label: 'Open billing' });
    expect(wayOn([opt('resume', 'Retry Implement'), opt('resume-at', 'Resume at Review')], auto, 'failed')).toEqual({ from: 'auto', label: 'Retry Implement stage' });
    expect(wayOn([opt('resume-at', 'Resume at Review'), opt('resume', 'Retry Implement')], null, 'failed')).toMatchObject({ from: 'option', label: 'Retry Implement' });
    expect(wayOn([opt('resume-at', 'Resume at Review')], null, 'failed')).toBeNull();
    expect(wayOn([], auto, 'running')).toBeNull();
  });
  test('it sits under the stage the record names', () => {
    expect(wayOnStage(view({ stage: 'Implement' }))).toBe('implement');
    expect(wayOnStage(view({ stage: 'Red tests' }))).toBe('red-tests');
  });
});

test('resume commands name a starting stage or permit the run', () => {
  expect(isResumeCommand('ai-sdlc-helper pipeline item --from implement')).toBe(true);
  expect(isResumeCommand('ai-sdlc-helper permit item all')).toBe(true);
  expect(isResumeCommand('git stash apply abc123')).toBe(false);
  expect(isResumeCommand('ai-sdlc-helper pipeline item --from')).toBe(false);
});

describe('the stop card: one main way on and the kind\'s other ways', () => {
  const cardOf = (v: RunView) => stopCard(kindOf(v), recoveryOptions(kindOf(v), v), v);
  const labels = (v: RunView) => { const c = cardOf(v); return c ? [c.primary.label, ...c.more.map(a => a.label)] : null; };

  const stashFix = { label: 'Apply my saved changes', command: 'git stash apply abc123' };
  const conflict = { pr: 'https://github.com/org/repo/pull/7', prState: 'OPEN', prConflicts: 'conflicting' } as const;

  test('a kept stash offers its recorded command with resume under more', () => {
    const card = cardOf(view({ recovery: { stage: 'Implement', diagnosis: 'Stash kept', autoAction: stashFix } }))!;
    expect(card.primary).toEqual({ do: 'copy-fix', label: 'Copy the command', command: stashFix.command });
    expect(card.note).toBe(`${stashFix.label}: run this in the run's worktree, then resume: ${stashFix.command}`);
    expect(card.more[0]).toMatchObject({ do: 'option', option: { action: 'resume' } });
  });

  test('a process timeout offers one retry of the stage, not the run\'s and the UI\'s both', () => {
    const autoAction = { label: 'Retry Implement stage', command: 'ai-sdlc-helper start item --from implement' };
    const attempts = [{ n: 1, error: 'agent process timed out after 1800000ms', log: 'impl-1.log' }];
    const card = cardOf(view({ attempts, recovery: { stage: 'Implement', kind: 'process', diagnosis: "Agent 'impl-1' crashed or failed: agent process timed out after 1800000ms", autoAction } } as unknown as Partial<RunView>))!;
    const labels = [card.primary.label, ...card.more.map(a => a.label)];
    expect(labels.filter(l => /^Retry Implement/.test(l))).toEqual(['Retry Implement stage']);
  });

  test('a recorded way on that does more than restart keeps the UI\'s plain retry beside it', () => {
    expect(restartsOnly({ command: 'ai-sdlc-helper start item --from implement' }, 'implement')).toBe(true);
    expect(restartsOnly({ command: 'ai-sdlc-helper start item --from implement' }, 'review')).toBe(false);
    expect(restartsOnly({ command: 'ai-sdlc-helper start item --from implement --model gpt-4o' }, 'implement')).toBe(false);
    expect(restartsOnly({ command: 'ai-sdlc-helper start item --from implement', env: { A: '1' } }, 'implement')).toBe(false);
    expect(restartsOnly({ command: 'ai-sdlc-helper permit item all allow' }, 'implement')).toBe(false);
    expect(restartsOnly(undefined, 'implement')).toBe(false);
  });

  test('a recorded repository retry takes precedence over a conflicting PR', () => {
    const autoAction = { label: 'Restart at Implement', command: 'ai-sdlc-helper pipeline item --from implement' };
    const card = cardOf(view({ ...conflict, recovery: { stage: 'Implement', diagnosis: 'Locked tests changed', autoAction } }))!;
    expect(card.primary).toEqual({ do: 'auto', label: autoAction.label });
  });

  test('a conflicting PR offers Resolve conflicts and keeps resume first under more', () => {
    const card = cardOf(view(conflict))!;
    expect(card.primary).toEqual({ do: 'resolve-conflicts', label: 'Resolve conflicts' });
    expect(card.more[0]).toMatchObject({ do: 'option', option: { action: 'resume' } });
    expect(card.more.filter(a => a.do === 'option' && a.option.action === 'resume')).toHaveLength(1);
  });

  test.each([{ prState: 'MERGED' }, { prConflicts: 'none' }, { pr: null }] as const)(
    'a repository stop with %o keeps its resume action', override => {
      const card = cardOf(view({ ...conflict, ...override, recovery: { stage: 'Implement', diagnosis: 'Branch moved' } }))!;
      expect(card.primary).toMatchObject({ do: 'option', label: 'Resume from Implement' });
    },
  );

  test('another stop kind keeps its recorded auto action', () => {
    const card = cardOf(view({ recovery: { stage: 'Implement', kind: 'process', diagnosis: 'Agent exited', autoAction: stashFix } }))!;
    expect(card.primary).toEqual({ do: 'auto', label: stashFix.label });
  });

  test('Stopped by you: one button, Resume where it stopped, and a neutral note', () => {
    const v = view({ state: 'interrupted', record: { stoppedBy: 'you' } as RunView['record'] });
    expect(labels(v)).toEqual(['Resume where it stopped']);
    expect(cardOf(v)!.note).toBe('Nothing to fix: it resumes on the same branch.');
  });

  test('killed from outside: retry, then the run log when the run wrote one', () => {
    const v = view({ state: 'interrupted', record: { stoppedBy: 'signal' } as RunView['record'], docs: ['logs/run.out'] });
    expect(labels(v)).toEqual(['Retry Implement', 'Switch model', 'Open log']);
    expect(cardOf(v)!.more.find(a => a.do === 'open-log')).toMatchObject({ path: 'logs/run.out' });
    expect(labels(view({ state: 'interrupted', record: { stoppedBy: 'signal' } as RunView['record'] }))).toEqual(['Retry Implement', 'Switch model']);
  });

  test('a timed-out process retries the same stage with twice its recorded timeout', () => {
    const v = view({ recovery: { stage: 'Implement', kind: 'process', diagnosis: 'agent exited 1' },
      attempts: [{ stage: 'implement', error: 'agent process timed out after 1800000ms' } as never] });
    const card = cardOf(v)!;
    expect(card.primary).toEqual({ do: 'raise-timeout', label: 'Raise timeout', ms: 3600000, stage: 'implement' });
    expect(card.more.map(a => a.label)).toEqual(['Retry Implement', 'Switch model', 'Show error']);
    expect(card.note).toBe('Retries with a 60 min timeout (was 30 min).');
  });

  test('timeoutOf reads the latest failed attempt only: an older timeout does not count', () => {
    expect(timeoutOf(view())).toBeNull();
    const older = { stage: 'implement', error: 'agent process timed out after 1800000ms' };
    expect(timeoutOf(view({ attempts: [older, { stage: 'implement', error: 'process exited with code 1' }] as RunView['attempts'] }))).toBeNull();
    expect(timeoutOf(view({ attempts: [older, { stage: 'implement', error: '' }] as RunView['attempts'] }))).toBe(1800000);
  });
  test('a process stop with another error keeps its usual buttons', () => {
    const v = view({ recovery: { stage: 'Implement', kind: 'process', diagnosis: 'agent exited 1' }, attempts: [{ stage: 'implement', error: 'boom' } as never] });
    expect(cardOf(v)!.primary.label).toBe('Retry Implement');
  });

  test('a process crash with a recorded attempt error offers its log and Show error', () => {
    const v = view({ recovery: { stage: 'Implement', diagnosis: 'agent exited 1' }, attempts: [{ stage: 'implement', error: 'boom', log: 'impl-2.log' } as never] });
    expect(kindOf(v)).toBe('process');
    expect(labels(v)).toEqual(['Retry Implement', 'Switch model', 'Open log', 'Show error']);
    expect(cardOf(v)!.more.find(a => a.do === 'open-log')).toMatchObject({ path: 'logs/impl-2.log' });
  });

  test('a stage check offers its details and, behind a confirmation, a later stage', () => {
    const v = view({ recovery: { stage: 'Implement', diagnosis: 'GREEN GATE FAILED: 2 failing tests' }, attempts: [{ stage: 'implement', error: 'agent process timed out after 1800000ms', log: '' } as never] });
    expect(kindOf(v)).toBe('stage-check');
    const c = cardOf(v)!;
    expect(c.primary.label).toBe('Retry Implement');
    expect(c.more.map(a => a.label)).toEqual(['Open details', 'Resume at Review']);
    expect(c.note).toBe('Skipping ahead is a bailout, behind a confirmation.');
  });

  test('an account stop with a recorded billing link puts Open billing first and keeps Retry', () => {
    const v = view({ recovery: { stage: 'Implement', kind: 'account', diagnosis: 'Insufficient balance. Top up at https://opencode.ai/console/billing?credits=1' } });
    const c = cardOf(v)!;
    expect(c.primary.label).toBe('Open billing');
    expect(c.more.map(a => a.label)).toEqual(['Retry Implement', 'Switch model']);
  });

  test('no card while the run runs or is done', () => {
    expect(cardOf(view({ state: 'running' }))).toBeNull();
    expect(cardOf(view({ state: 'done' }))).toBeNull();
  });

  const question = { n: 1, title: 'TTL', body: '', suggested: 'One hour', answer: '' };
  const second = { ...question, n: 2, title: 'Retries', suggested: 'Three' };

  test('a questions pause offers to accept all when every question has a suggestion', () => {
    expect(cardOf(view({ state: 'paused', questions: [question, second] }))).toEqual({
      primary: { do: 'answer-here', label: 'Answer here' },
      more: [{ do: 'accept-all', label: 'Accept all suggestions' }],
      note: '',
    });
  });

  test.each(['', '  '])('a blank suggestion leaves only Answer here', suggested => {
    expect(labels(view({ state: 'paused', questions: [question, { ...second, suggested }] }))).toEqual(['Answer here']);
  });

  test('a questions card requires a pause and at least one question', () => {
    expect(stopCard('questions', [], view({ state: 'failed', questions: [question] }))).toBeNull();
    expect(stopCard('questions', [], view({ state: 'paused' }))).toBeNull();
  });

  test('unanswered questions use current drafts before saved answers', () => {
    const questions = [question, { ...second, answer: 'Saved' }];
    expect(unansweredQuestions(questions, {})).toEqual([question]);
    expect(unansweredQuestions(questions, { 1: 'Draft', 2: ' ' })).toEqual([questions[1]]);
    expect(unansweredQuestions(questions, { 1: 'Draft' })).toEqual([]);
  });

  test('a permission pause offers a run-only allowance or resuming without the refused actions', () => {
    const permissions = [{ stage: 'Spec', tool: 'bash', detail: 'curl', rule: 'curl', protected: false }];
    expect(cardOf(view({ state: 'paused', permissions }))).toEqual({
      primary: { do: 'allow-once', label: 'Allow once' },
      more: [{ do: 'resume-without', label: 'Resume without them' }],
      note: '',
    });
    expect(stopCard('permission', [], view({ state: 'failed', permissions }))).toBeNull();
    expect(stopCard('permission', [], view({ state: 'paused' }))).toBeNull();
  });
});
