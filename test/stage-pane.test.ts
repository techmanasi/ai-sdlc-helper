import { describe, expect, test } from 'vitest';
import { agentNote, answeredBetween, attemptGroups, attemptGroupsLabel, attemptMarksLabel, attemptDuration, attemptPills, attemptRowDetails, attemptSteps, attemptsByRound, beforeAttemptPlan, backBar, backToImplementText, doneFoldLabel, edgeScrollTarget, findingsDoc, fixLoopBadge, foldDone, followedStage, followNote, hiddenCounts, mayAutoScroll, paneTone, phoneOpens, pickRound, prBadge, roundAttempts, roundCostUsd, roundEndKind, roundEndParts, roundQuestions, roundLost, roundMoneyText, roundTokens, roundEndText, roundError, roundHeaderParts, roundLabel, roundMarks, roundMarksLabel, roundsOf, roundStartText, roundStartTone, scrollTarget, shownGroups, shownStage, stepPills, waitsFor } from '../web/ui/src/stagePane.js';
import type { AttemptRound, StageRound, StepSpan } from '../web/ui/src/api.js';

const attempt = (over: Partial<AttemptRound> = {}): AttemptRound => ({
  at: '2026-11-28T10:00:00Z', stage: 'implement', agent: 'impl-1',
  durationSec: 30, exitCode: 1, responseChars: 100, turns: 2, tokens: 100,
  denied: [], filesChanged: [], warnings: [], ...over,
});

const stage = (name: string, state: string) => ({ name, key: name.toLowerCase().replace(' ', '-'), state: state as never });
const rail = (states: Record<string, string>) => Object.entries(states).map(([n, s]) => stage(n, s));

describe('the stage the pane follows', () => {
  test('the running stage, else the one that paused or failed', () => {
    expect(followedStage(rail({ Spec: 'done', Plan: 'active', 'Red tests': 'pending' }), { state: 'running', stage: 'Plan' })).toBe('plan');
    expect(followedStage(rail({ Spec: 'done', Plan: 'done', 'Red tests': 'failed', Implement: 'pending' }), { state: 'failed', stage: 'Red tests' })).toBe('red-tests');
    expect(followedStage(rail({ Spec: 'paused' }), { state: 'paused', stage: 'Spec' })).toBe('spec');
  });
  test('a ready run follows the stage it resumes at; a finished run the last that ran; a new run the first', () => {
    expect(followedStage(rail({ Spec: 'done', Plan: 'done', 'Red tests': 'pending' }), { state: 'ready', stage: 'Red tests' })).toBe('red-tests');
    expect(followedStage(rail({ Spec: 'done', Plan: 'done', Review: 'done', Finalise: 'pending' }), { state: 'done', stage: 'Review' })).toBe('review');
    expect(followedStage(rail({ Spec: 'pending', Plan: 'pending' }), { state: 'not started', stage: 'Spec' })).toBe('spec');
    expect(followedStage([], { state: 'done', stage: '' })).toBe('');
  });
  test('a picked stage wins while it exists; one that left the rail falls back to the followed stage', () => {
    const r = rail({ Spec: 'done', Plan: 'active' });
    expect(shownStage(r, 'plan', 'spec')).toBe('spec');
    expect(shownStage(r, 'plan', '')).toBe('plan');
    expect(shownStage(r, 'plan', 'resolve-conflicts')).toBe('plan');
  });
});

describe('what the pane says', () => {
  test('tone by state', () => {
    expect(['failed', 'paused', 'active', 'done', 'pending', 'skipped'].map(s => paneTone(s as never))).toEqual(['stop', 'stop', 'run', 'done', 'idle', 'idle']);
  });
  test('the follow note names why the stage is shown, and is empty for a picked stage or a finished one', () => {
    expect(followNote('active', true)).toBe('Following the running stage');
    expect(followNote('failed', true)).toBe('Following the stage where the run stopped');
    expect(followNote('active', false)).toBe('');
    expect(followNote('done', true)).toBe('');
  });
  test('the back bar names both stages and the way back; null on the followed stage', () => {
    const r = rail({ Spec: 'done', Plan: 'done', 'Red tests': 'done', Implement: 'active', Review: 'pending' });
    expect(backBar(r, 'implement', 'implement')).toBeNull();
    expect(backBar(r, 'implement', 'plan')).toEqual({ text: 'You are looking at Plan. Implement is running. This pane goes back to the running stage by itself when the run moves on.', back: 'Back to Implement', live: true });
    expect(backBar(r, 'implement', 'review')?.text).toMatch(/^You are looking at Review, which has not started\./);
    const f = rail({ Spec: 'done', 'Red tests': 'failed', Plan: 'done' });
    expect(backBar(f, 'red-tests', 'plan')).toMatchObject({ text: 'You are looking at Plan. The run stopped at Red tests.', back: 'Back to Red tests', live: false });
  });
  test('what a stage that has not started waits for', () => {
    expect(waitsFor('Review')).toEqual(['Implement', 'Test repair, if needed']);
    expect(waitsFor('Nope')).toEqual([]);
  });
});

describe('rounds', () => {
  const step = (id: string) => ({ id, started: 'a', ended: 'b' });
  test('a span without rounds stands in as one round; a missing span has none', () => {
    expect(roundsOf(undefined)).toEqual([]);
    const old = { stage: 'Spec', started: 's', ended: 'e', passes: 1, steps: [step('a')], usage: {} as never };
    expect(roundsOf(old)).toEqual([{ started: 's', ended: 'e', steps: [step('a')] }]);
    expect(roundsOf({ ...old, rounds: [{ started: '1', ended: '2', steps: [] }, { started: '3', ended: null, steps: [] }] })).toHaveLength(2);
  });
  test('the round on view is the picked one when it exists, else the latest', () => {
    const rs = [{ started: '1', ended: '2', steps: [] }, { started: '3', ended: null, steps: [] }];
    expect([0, 1, 2, 3, -1].map(n => pickRound(rs, n))).toEqual([2, 1, 2, 2, 2]);
    expect(roundLabel(1)).toBe('');
    expect(roundLabel(3)).toBe('Round 3');
    expect(roundLabel(undefined)).toBe('');
  });
});

describe('round marks on the tile', () => {
  const round = (extra: Partial<StageRound> = {}): StageRound => ({ started: '2026-11-28T10:00:00Z', ended: '2026-11-28T10:01:00Z', steps: [], ...extra });
  test('one mark per round, with a tone taken only from the record', () => {
    expect(roundMarks([
      round({ cause: 'questions', next: 'pause' }),
      round({ cause: 'passed', next: 'next-stage' }),
      round({ cause: 'check-failed', next: 'retry' }),
      round({ ended: null }),
      round(),
    ])).toEqual([
      { n: 1, tone: 'stop', label: 'questions' },
      { n: 2, tone: 'done', label: 'passed' },
      { n: 3, tone: 'stop', label: 'check failed' },
      { n: 4, tone: 'run', label: 'running' },
      { n: 5, tone: 'idle', label: '' },
    ]);
  });
  test('the accessible label names each recorded cause, a running round, and nothing for a missing cause', () => {
    const rs = [round({ cause: 'questions' }), round({ cause: 'passed' }), round({ ended: null }), round()];
    expect(roundMarksLabel(rs)).toBe('Rounds: 1 questions, 2 passed, 3 running, 4');
    expect(roundMarksLabel([])).toBe('');
    expect(roundMarksLabel([round()])).toBe('Rounds: 1');
  });
  test('a round with no cause (an older run) is marked by the end state its run recorded', () => {
    expect(roundMarks([
      round({ status: 'paused' }),
      round({ status: 'failed' }),
      round({ status: 'stopped' }),
      round({ status: 'completed' }),
      round({ status: 'failed', cause: 'questions' }),
    ])).toEqual([
      { n: 1, tone: 'stop', label: 'paused' },
      { n: 2, tone: 'stop', label: 'failed' },
      { n: 3, tone: 'stop', label: 'stopped' },
      { n: 4, tone: 'done', label: 'passed' },
      { n: 5, tone: 'stop', label: 'questions' },
    ]);
  });
  test('every cause has its own word', () => {
    const causes: StageRound['cause'][] = ['passed', 'check-failed', 'questions', 'permission', 'limit', 'error', 'stopped', 'review-changes'];
    expect(roundMarks(causes.map(cause => round({ cause }))).map(m => m.label)).toEqual([
      'passed', 'check failed', 'questions', 'permission', 'limit', 'error', 'stopped', 'review changes',
    ]);
  });
});

describe('the rounds in the pane', () => {
  const round = (extra: Partial<StageRound> = {}): StageRound => ({ started: '2026-11-28T10:00:00Z', ended: '2026-11-28T10:01:00Z', steps: [], ...extra });
  const usage = (costUsd: number | null) => ({ input: null, output: null, cacheRead: null, cacheWrite: null, costUsd });

  test('Implement marks keep their attempt numbers and end each recorded round', () => {
    const rounds = [round({ cause: 'limit' }), round({ started: '2026-11-28T10:02:00Z', ended: null })];
    const attempts = [attempt(), attempt({ at: rounds[0].ended! }), attempt({ stage: 'plan' }), attempt({ at: rounds[1].started, running: true })];
    const groups = attemptGroups(rounds, attempts, 5);
    expect(groups.map(g => [g.end, g.cause, g.marks.map(m => [m.n, m.label])])).toEqual([
      ['stop', 'limit', [[1, 'failed'], [2, 'failed']]],
      [null, 'running', [[3, 'running'], [4, 'left'], [5, 'left']]],
    ]);
    expect(attemptGroupsLabel(groups, rounds.length)).toBe('Round 1: attempt 1 failed, attempt 2 failed, limit. Round 2: attempt 3 running, 2 left');
    expect(attemptGroups([round({ cause: 'passed' })], [])).toEqual([{ marks: [], end: 'done', cause: 'passed' }]);
  });

  test('unmatched attempts share an unnumbered group and older runs keep their label', () => {
    const rows = [attempt(), attempt({ at: '2026-11-28T10:02:00Z', running: true })];
    const older = attemptGroups([], rows, 3);
    expect(older).toHaveLength(1);
    expect(older[0].end).toBeNull();
    expect(attemptGroupsLabel(older, 0)).toBe('Attempts: 1 failed, 2 running, 1 left');
    expect(attemptGroupsLabel(attemptGroups([], [], 3), 0)).toBe('');
    const partial = attemptGroups([round({ status: 'completed' })], rows, 3);
    expect(attemptGroupsLabel(partial, 1)).toBe('Round 1: attempt 1 failed, passed. Attempts: 2 running, 1 left');
  });

  test('only a latest review-started round gets the last recorded fix loop', () => {
    const review = round({ startedBy: 'review' });
    const outcomes = ['fix loop 1 of 3', 'changes: fix loop 2 of 3', 'pass'].map(outcome => ({ outcome }));
    expect(fixLoopBadge([round(), review], outcomes)).toBe('fix loop 2 of 3');
    expect(fixLoopBadge([review, round({ startedBy: 'resume' })], outcomes)).toBe('');
    expect(fixLoopBadge([], outcomes)).toBe('');
    expect(fixLoopBadge([review], [{ outcome: 'changes' }])).toBe('');
    expect(fixLoopBadge([review])).toBe('');
  });

  test('the first-round agent note needs a later round and a recorded difference or cost', () => {
    const first = round({ agent: 'claude', model: 'sonnet' });
    const latest = round({ agent: 'claude', model: 'opus', started: '2026-11-28T10:02:00Z', ended: null });
    const rows = [attempt({ usage: usage(0.27) }), attempt({ at: latest.started, usage: usage(1) }), attempt({ stage: 'review', usage: usage(2) })];
    expect(agentNote([first], rows, 'implement')).toBe('');
    expect(agentNote([first, latest], rows, 'implement')).toBe('Round 1 used claude · sonnet · $0.27');
    expect(agentNote([first, latest], [], 'implement')).toBe('Round 1 used claude · sonnet');
    expect(agentNote([first, latest, first], rows, 'implement')).toBe('Round 1 used $0.27');
    expect(agentNote([first, round()], [], 'implement')).toBe('');
    expect(agentNote([round(), latest], [attempt({ usage: usage(0) })], 'implement')).toBe('Round 1 used $0.00');
  });

  test('Implement attempt numbers continue across rounds', () => {
    const first = attempt();
    const second = attempt({ at: round().ended! });
    const third = attempt({ at: '2026-11-28T10:02:00Z' });
    const rounds = [round(), round({ started: third.at, ended: null })];
    expect(attemptsByRound(rounds, [first, second, third])).toEqual({
      perRound: [[{ attempt: first, n: 1 }, { attempt: second, n: 2 }], [{ attempt: third, n: 3 }]],
      loose: [],
    });
  });

  test('unmatched attempts keep their numbers and other stages are ignored', () => {
    const outside = attempt({ at: '2026-11-28T09:59:59Z' });
    const inside = attempt();
    expect(attemptsByRound([round()], [outside, attempt({ stage: 'review' }), inside])).toEqual({
      perRound: [[{ attempt: inside, n: 3 }]], loose: [{ attempt: outside, n: 1 }],
    });
    expect(attemptsByRound([], [outside, inside])).toEqual({
      perRound: [], loose: [{ attempt: outside, n: 1 }, { attempt: inside, n: 2 }],
    });
  });

  test('an attempt on a shared boundary is shown once without guessing its round', () => {
    const shared = attempt({ at: round().ended! });
    expect(attemptsByRound([round(), round({ started: shared.at, ended: null })], [shared])).toEqual({
      perRound: [[], []], loose: [{ attempt: shared, n: 1 }],
    });
  });

  test('attempts match the stage and inclusive round bounds, with an open end while running', () => {
    const start = attempt();
    const end = attempt({ at: round().ended! });
    const later = attempt({ at: '2026-11-28T10:01:01Z' });
    const attempts = [attempt({ at: '2026-11-28T09:59:59Z' }), start, attempt({ stage: 'review' }), end, later];
    expect(roundAttempts(round(), 'implement', attempts)).toEqual([start, end]);
    expect(roundAttempts(round({ ended: null }), 'implement', attempts)).toEqual([start, end, later]);
  });
  test('the Review round takes its parallel reviewers and summariser; Resolve conflicts its reviewers and judge', () => {
    const reviewers = ['review', 'review-2', 'review-summary'].map(stage => attempt({ stage }));
    expect(roundAttempts(round(), 'review', [...reviewers, attempt({ stage: 'resolve-review-1' })])).toEqual(reviewers);
    const resolve = ['resolve-conflicts', 'resolve-review-1', 'resolve-judge'].map(stage => attempt({ stage }));
    expect(roundAttempts(round(), 'resolve-conflicts', [...resolve, attempt({ stage: 'review' })])).toEqual(resolve);
  });
  test('only recorded costs contribute, including a recorded zero', () => {
    const unknown = [attempt(), attempt({ usage: usage(null) })];
    expect(roundCostUsd(unknown)).toBeNull();
    expect(roundCostUsd([...unknown, attempt({ usage: usage(0) })])).toBe(0);
    expect(roundCostUsd([...unknown, attempt({ usage: usage(0.4) }), attempt({ usage: usage(0.02) })])).toBeCloseTo(0.42);
  });
  test.each([
    ['questions', 'questions'], ['permission', 'permission'], ['limit', 'account'], ['error', 'process'],
    ['stopped', 'stopped'], ['check-failed', 'check'], ['review-changes', 'loop'], ['passed', 'passed'], [undefined, ''],
  ] as const)('maps the recorded cause %s to its card kind', (cause, kind) => {
    expect(roundEndKind(round({ cause }))).toBe(kind);
  });
  test('separates the cause from the recorded hand-off', () => {
    const current = round({ cause: 'limit', agent: 'agy', model: 'old', next: 'retry' });
    const next = round({ agent: 'agy', model: 'new', startedBy: 'retry' });
    const end = roundEndParts(current, undefined, next, 2);
    expect(end).toEqual({ cause: 'Out of credits (agy)', rest: ['switched to agy · new and retried at 10:00', 'round 2'] });
    expect([end!.cause, ...end!.rest].join(' → ')).toBe(roundEndText(current, undefined, next, 2));
    expect(roundEndParts(round({ ended: null }))).toBeNull();
  });
  test('recognizes accepted suggestions and keeps custom answers', () => {
    const questions = [' ACCEPT ', ' yEs ', 'later'].map((answer, i) => ({ n: i + 1, title: 'When?', suggested: ' Yes', answer }));
    expect(roundQuestions(round({ questions }))).toEqual(questions.map((q, i) => ({ ...q, took: i < 2 })));
    expect(roundQuestions(round())).toEqual([]);
  });

  test('puts recorded questions and the answer time on the end card once', () => {
    const questions = [{ n: 1, title: 'When?', suggested: 'now', answer: 'accept' }];
    const prev = round({ cause: 'questions', next: 'pause', answeredAt: '2026-11-28T10:02:00' });
    const next = round({ startedBy: 'resume' });
    expect(roundEndParts(prev)).toEqual({ cause: 'Questions', rest: ['paused for your answers'] });
    expect(roundEndParts({ ...prev, questions }, undefined, next, 2)).toEqual({
      cause: 'Asked 1 question', rest: ['you answered at 10:02', 'round 2'],
    });
    expect(answeredBetween({ ...prev, questions }, next)).toBe('');
    expect(roundEndParts({ ...prev, questions: [...questions, ...questions], answeredAt: undefined })).toEqual({
      cause: 'Asked 2 questions', rest: [],
    });
  });

  test('sums only token counts recorded for this round', () => {
    const tokens = (records: AttemptRound[]) => roundTokens(round(), 'implement', records);
    expect(tokens([attempt({ tokens: null })])).toBeNull();
    expect(tokens([attempt({ tokens: 0 })])).toBe(0);
    expect(tokens([attempt(), attempt(), attempt({ stage: 'plan' })])).toBe(200);
  });
  test('money follows the switch and marks only recorded live values', () => {
    expect(roundMoneyText('cost', 0.27, 915000, false)).toBe('≈$0.27 · 915k tok');
    expect(roundMoneyText('tokens', 0.27, 915000, true)).toBe('915k tok so far');
    expect(roundMoneyText('off', 0.27, 915000, true)).toBe('');
    expect(roundMoneyText('cost', null, 915000, false)).toBe('915k tok');
    expect(roundMoneyText('cost', 0.27, null, true)).toBe('≈$0.27 so far');
    expect(roundMoneyText('tokens', 0.27, null, true)).toBe('');
    expect(roundMoneyText('cost', null, null, true)).toBe('');
    expect(roundMoneyText('cost', 0, 0, false)).toBe('≈$0.00 · 0 tok');
  });
  test('loss uses only the last failed attempt of a cut-short round', () => {
    const failed = attempt({ usage: usage(0.27), tokens: 915000 });
    const success = attempt({ exitCode: 0 });
    const lost = (records: AttemptRound[], cause: StageRound['cause'] = 'error') => roundLost(round({ cause }), 'implement', records);
    expect(lost([attempt(), failed])).toEqual({ usd: 0.27, tokens: 915000 });
    expect(lost([{ ...success, gate: { failing: ['tests'], warnings: [] } }])).toEqual({ usd: null, tokens: 100 });
    expect(lost([failed, success])).toBeNull();
    expect(lost([failed], 'passed')).toBeNull();
    expect(lost([failed], 'review-changes')).toBeNull();
    expect(lost([attempt({ tokens: null })])).toBeNull();
    expect(lost([])).toBeNull();
  });
  test('the header shows recorded agent, model and duration for this round', () => {
    const now = Date.parse('2026-11-28T10:03:05Z');
    expect(roundHeaderParts(round({ agent: 'claude', model: 'sonnet', ended: null }), now))
      .toEqual(['claude · sonnet', '3m 05s']);
    expect(roundHeaderParts(round({ agent: 'claude' }), now)).toEqual(['claude', '1m 00s']);
    expect(roundHeaderParts(round({ started: '' }), now)).toEqual([]);
  });
  test('the start tone follows the recorded reason', () => {
    expect((['run', 'resume', 'retry', 'review', 'user'] as const).map(startedBy => roundStartTone(round({ startedBy }))))
      .toEqual(['muted', 's-paused', 's-failed', 'kind-loop', 's-paused']);
    expect(roundStartTone(round({ startedBy: 'retry' }), round({ cause: 'limit' }))).toBe('kind-account');
    expect(roundStartTone(round())).toBe('');
  });
  test('the start line uses only a recorded reason', () => {
    expect((['run', 'resume', 'retry', 'review', 'user'] as const).map(startedBy => roundStartText(round({ startedBy })))).toEqual([
      'started: the run reached this stage', 'started: resumed', 'started: retry', 'started: review asked for changes', 'started: you started it',
    ]);
    expect(roundStartText(round())).toBe('');
    expect(roundStartText(undefined)).toBe('');
  });
  test('findings use the matching changes verdict and a listed review document', () => {
    const rounds = [round({ cause: 'limit' }), round({ cause: 'review-changes' }), round({ cause: 'review-changes' })];
    const reviews = [{ round: 1, verdict: 'changes' }, { round: 2, verdict: 'pass' }, { round: 5, verdict: 'changes' }] as const;
    const docs = ['review-1.md', 'review-2.md', 'review-5.md'];
    expect(findingsDoc(rounds, 1, reviews, docs)).toBe('review-1.md');
    expect(findingsDoc(rounds, 2, reviews, docs)).toBe('review-5.md');
    expect(findingsDoc(rounds, 0, reviews, docs)).toBe('');
    expect(findingsDoc(rounds, 1, [], docs)).toBe('');
    expect(findingsDoc(rounds, 2, reviews.slice(0, 2), docs)).toBe('');
    expect(findingsDoc(rounds, 2, reviews, ['review-2.md'])).toBe('');
  });
  test('the end line names the cause and what came next, in words', () => {
    expect(roundEndText(round({ cause: 'questions', next: 'pause' }))).toBe('Questions → paused for your answers');
    expect(roundEndText(round({ cause: 'check-failed', next: 'retry' }))).toBe('Check failed → retry');
    expect(roundEndText(round({ cause: 'passed', next: 'next-stage' }))).toBe('Passed → next stage');
    expect(roundEndText(round({ cause: 'review-changes', next: 'retry' }))).toBe('Review changes → retry');
    expect(roundEndText(round({ cause: 'stopped', next: 'stop' }))).toBe('Stopped');
    expect(roundEndText(round({ cause: 'stopped', next: 'stop' }), 'you')).toBe('Stopped by you');
    expect(roundEndText(round({ cause: 'stopped', next: 'stop' }), 'signal')).toBe('Killed from outside, not by Stop');
    expect(roundEndText(round({ cause: 'stopped', next: 'stop' }), 'gone')).toBe('The supervisor is gone (killed or crashed)');
    expect(roundEndText(round({ cause: 'permission', next: 'pause' }))).toBe('Permission → pause');
    expect(roundEndText(round({ cause: 'limit', next: 'retry' }))).toBe('Out of credits → retry');
    expect(roundEndText(round({ cause: 'error', next: 'stop' }))).toBe('Error → the run stopped');
  });
  test.each([
    ['resume', 'resumed'], ['retry', 'retried'], ['user', 'you started it again'],
    ['review', 'review asked for changes'], ['run', 'the run came back to it'],
  ] as const)('uses the next round started by %s', (startedBy, action) => {
    const next = round({ startedBy, started: '2026-11-29T01:15:00Z' });
    expect(roundEndText(round({ cause: 'limit', next: 'retry' }), undefined, next, 2))
      .toBe(`Out of credits → ${action} at 01:15 → round 2`);
  });
  test('names a switch only when both identities are fully recorded and differ', () => {
    const current = round({ cause: 'limit', next: 'retry', agent: 'claude', model: 'sonnet' });
    const next = round({ startedBy: 'retry', agent: 'claude', model: 'sonnet', started: '' });
    for (const changed of [{ agent: 'codex' }, { model: 'opus' }]) {
      const later = { ...next, ...changed };
      expect(roundEndText(current, undefined, later, 2))
        .toBe(`Out of credits (claude) → switched to ${later.agent} · ${later.model} and retried → round 2`);
    }
    expect(roundEndText(current, undefined, next)).toBe('Out of credits (claude) → retried');
    for (const missing of [{ agent: undefined, model: 'other' }, { agent: 'other', model: undefined }]) {
      expect(roundEndText({ ...current, ...missing }, undefined, next)).toBe(missing.agent ? 'Out of credits (other) → retried' : 'Out of credits → retried');
      expect(roundEndText(current, undefined, { ...next, ...missing })).toBe('Out of credits (claude) → retried');
    }
  });
  test('keeps the recorded cause, stop attribution and distinct outcomes', () => {
    const next = round({ startedBy: 'resume', started: '2026-11-29T09:40:00Z' });
    const suffix = ' → resumed at 09:40 → round 3';
    expect(roundEndText(round({ cause: 'stopped', next: 'stop' }), 'you', next, 3)).toBe('Stopped by you' + suffix);
    expect(roundEndText(round({ cause: 'questions', next: 'pause' }), undefined, next, 3)).toBe('Questions' + suffix);
    expect(roundEndText(round({ cause: 'passed', next: 'next-stage' }), undefined, next, 3)).toBe('Passed → next stage' + suffix);
    expect(roundEndText(round({ cause: 'error', next: 'stop' }), undefined, next, 3)).toBe('Error → the run stopped' + suffix);
    expect(roundEndText(round({ cause: 'limit', next: 'retry' }), undefined, round(), 3)).toBe('Out of credits → retry');
    expect(roundEndText(round({ status: 'completed' }), undefined, next, 3)).toBe('Passed');
  });
  test('returns the last non-empty error from attempts in this stage and round', () => {
    const attempts = [
      attempt({ stage: 'plan', error: 'first' }), attempt({ stage: 'plan', error: 'last\nline' }),
      attempt({ stage: 'plan', error: '' }), attempt({ stage: 'plan' }), attempt({ error: 'another stage' }),
      attempt({ stage: 'plan', at: '2026-11-28T11:00:00Z', error: 'later round' }),
    ];
    expect(roundError(round(), 'plan', attempts)).toBe('last\nline');
    expect(roundError(round(), 'plan', attempts.slice(2))).toBe('');
  });
  test('a round with no cause says how it ended from the end row, and that the reason was not recorded', () => {
    expect(roundEndText(round({ status: 'failed' }))).toBe('Failed · the reason was not recorded (a run from before round records)');
    expect(roundEndText(round({ status: 'paused' }))).toBe('Paused · the reason was not recorded (a run from before round records)');
    expect(roundEndText(round({ status: 'completed' }))).toBe('Passed');
    expect(roundEndText(round({ status: 'started' }))).toBe('');
    expect(roundEndText(round({ status: 'failed', ended: null }))).toBe('');
    expect(roundEndText(round({ status: 'failed', cause: 'check-failed', next: 'retry' }))).toBe('Check failed → retry');
  });
  test('an earlier round that failed shows its last step cut, though the stage is shown as done', () => {
    const r = round({ status: 'failed', steps: [{ id: 'write-red-tests', started: '2026-11-28T10:00:00Z', ended: '2026-11-28T10:01:00Z' }] });
    expect(stepPills(r, 'done', [], '2026-11-28T10:01:00Z', 0)[0]).toEqual({ id: 'write-red-tests', label: 'Writing the failing tests', state: 'cut', time: 'failed at 1m 00s' });
    expect(stepPills({ ...r, status: 'completed' }, 'done', [], '2026-11-28T10:01:00Z', 0)[0].state).toBe('done');
  });
  test('a missing field is no claim: no cause, no next, or still running', () => {
    expect(roundEndText(round())).toBe('');
    expect(roundEndText(undefined)).toBe('');
    expect(roundEndText(round({ ended: null, cause: 'passed', next: 'next-stage' }))).toBe('');
    expect(roundEndText(round({ cause: 'passed' }))).toBe('Passed');
  });
  test('the answered line needs both the end and the recorded answer time', () => {
    const prev = round({ ended: '2026-11-28T10:00:00Z', answeredAt: '2026-11-28T10:00:58Z' });
    const next = round({ started: '2026-11-28T10:00:58Z' });
    expect(answeredBetween(prev, next)).toBe('You answered · 00:58');
    expect(answeredBetween(prev, next, 3)).toBe('You answered 3 · 00:58');
    expect(answeredBetween({ ...prev, answeredAt: '2026-11-28T10:02:05Z' }, next)).toBe('You answered · 02:05');
    expect(answeredBetween({ ...prev, answeredAt: undefined }, next)).toBe('');
    expect(answeredBetween({ ...prev, ended: null }, next)).toBe('');
    expect(answeredBetween(prev, undefined)).toBe('');
    expect(answeredBetween({ ...prev, answeredAt: '2026-11-28T09:59:00Z' }, next)).toBe('');
    expect(answeredBetween({ ...prev, answeredAt: 'not a time' }, next)).toBe('');
  });
});

describe('the pull request badge', () => {
  const url = 'https://github.com/o/r/pull/42';
  test('none without a pull request', () => {
    expect(prBadge({})).toBeNull();
    expect(prBadge({ pr: null })).toBeNull();
  });
  test('merged, closed, CI passed, failed, running, and not yet reported', () => {
    expect(prBadge({ pr: url, prState: 'MERGED' })?.text).toBe('PR · merged');
    expect(prBadge({ pr: url, prState: 'CLOSED' })?.tone).toBe('plain');
    expect(prBadge({ pr: url, prState: 'OPEN', prCi: 'passed' })).toMatchObject({ text: 'PR · CI ✓', tone: 'ok', title: 'Pull request #42 is open and its CI passed' });
    expect(prBadge({ pr: url, prCi: 'failed' })).toMatchObject({ text: 'PR · CI ✕', tone: 'bad' });
    expect(prBadge({ pr: url, prCi: 'in progress' })).toMatchObject({ text: 'PR · CI …', tone: 'wait' });
    expect(prBadge({ pr: url, prCi: 'none' })).toMatchObject({ text: 'PR · open', tone: 'wait' });
  });
});

describe('the rail on a narrow window', () => {
  const tiles = [0, 1, 2, 3, 4, 5].map(i => ({ left: i * 160, width: 150 }));
  test('leading done stages fold only when the un-folded rail does not fit', () => {
    const r = rail({ Spec: 'done', Plan: 'done', 'Red tests': 'done', Implement: 'done', 'Test repair': 'active', Review: 'pending' });
    const fold = foldDone(r, false, 'test-repair');
    expect(fold.folded.map(s => s.name)).toEqual(['Spec', 'Plan', 'Red tests', 'Implement']);
    expect(fold.shown.map(s => s.name)).toEqual(['Test repair', 'Review']);
    expect(doneFoldLabel(fold.folded)).toBe('4 stages done: Spec, Plan, Red tests, Implement');
    expect(foldDone(r, true, 'test-repair')).toEqual({ folded: [], shown: r });
  });
  test('the fold never takes a live stage or the picked stage, and never leaves only a fold', () => {
    const stopped = rail({ Spec: 'done', Plan: 'paused', 'Red tests': 'failed', Implement: 'active' });
    expect(foldDone(stopped, false, '').folded.map(s => s.name)).toEqual(['Spec']);
    expect(foldDone(stopped, false, '').shown.map(s => s.name)).toEqual(['Plan', 'Red tests', 'Implement']);
    const picked = rail({ Spec: 'done', Plan: 'done', Implement: 'active' });
    expect(foldDone(picked, false, 'plan').folded.map(s => s.name)).toEqual(['Spec']);
    expect(foldDone(picked, false, 'spec').folded).toEqual([]);
    expect(doneFoldLabel(foldDone(picked, false, 'plan').folded)).toBe('1 stage done: Spec');
    const allDone = rail({ Spec: 'done', Plan: 'done' });
    expect(foldDone(allDone, false, '').shown.map(s => s.name)).toEqual(['Plan']);
  });
  test('hidden counts per edge: a tile counts once its middle is out of view', () => {
    expect(hiddenCounts(tiles, 0, 500)).toEqual({ left: 0, right: 3 });
    expect(hiddenCounts(tiles, 320, 500)).toEqual({ left: 2, right: 1 });
    expect(hiddenCounts(tiles, 0, 2000)).toEqual({ left: 0, right: 0 });
  });
  test('scroll target: null when in view, else lands with a margin', () => {
    expect(scrollTarget(tiles[1], 0, 500)).toBeNull();
    expect(scrollTarget(tiles[5], 0, 500)).toBe(800 + 150 - 500 + 48);
    expect(scrollTarget(tiles[1], 300, 500)).toBe(112);
    expect(scrollTarget(tiles[0], 100, 500)).toBe(0);
  });
  test('edge arrows bring the nearest hidden tile into view and disappear when that side has none', () => {
    expect(edgeScrollTarget(tiles, 0, 500, 'right')).toBe(178);
    expect(edgeScrollTarget(tiles, 320, 500, 'left')).toBe(112);
    expect(edgeScrollTarget(tiles, 0, 2000, 'right')).toBeNull();
    expect(edgeScrollTarget(tiles, 0, 500, 'left')).toBeNull();
  });
  test('auto scroll leaves the rail alone for a few seconds after the user scrolled it', () => {
    expect(mayAutoScroll(10_000, 12_000)).toBe(false);
    expect(mayAutoScroll(10_000, 14_000)).toBe(true);
    expect(mayAutoScroll(0, 1_000_000)).toBe(true);
  });
});

describe('the phone', () => {
  test('the details open by themselves only for a stage that paused or failed', () => {
    expect([undefined, 'active', 'done', 'pending', 'paused', 'failed'].map(s => phoneOpens(s as never))).toEqual([false, false, false, false, true, true]);
  });
});

describe('Implement attempts', () => {
  test('the tile label counts failed and running attempts and the recorded attempts left', () => {
    const rows = [attempt({ agent: 'impl-1' }), attempt({ agent: 'impl-2' }), attempt({ agent: 'impl-3', exitCode: 0, running: true })];
    expect(attemptMarksLabel(rows, 5)).toBe('Attempts: 1 failed, 2 failed, 3 running, 2 left');
  });

  test('no "left" without a recorded max, and no label without recorded attempts', () => {
    const rows = [attempt(), attempt({ agent: 'impl-2', exitCode: 0, running: true })];
    expect(attemptMarksLabel(rows)).toBe('Attempts: 1 failed, 2 running');
    expect(attemptMarksLabel([], 5)).toBe('');
    // A max already used up adds no remaining marks.
    expect(attemptMarksLabel(rows, 2)).toBe('Attempts: 1 failed, 2 running');
  });

  test('the back-to line uses the recorded gate failures, else the error first line, else nothing', () => {
    expect(backToImplementText(attempt({ gate: { failing: ['a', 'b', 'c'], warnings: [] } }))).toBe('↩ Back to Implementing: 3 tests failing');
    expect(backToImplementText(attempt({ error: 'Error: lint failed\n  at line 4', gate: { failing: ['a'], warnings: [] } }))).toBe('↩ Back to Implementing: 1 test failing');
    expect(backToImplementText(attempt({ error: '  Error: lint failed  \n  at line 4' }))).toBe('↩ Back to Implementing: Error: lint failed');
    expect(backToImplementText(attempt())).toBe('');
  });
});

test('only the running pill counts up and a stop keeps its time after reload', () => {
  const started = '2026-11-19T12:00:00Z';
  const ended = '2026-11-19T12:00:42Z';
  const step = { id: 'write-red-tests', started, ended: null };
  const round = { started, ended: null, steps: [step] };
  const plan = ['write-red-tests', 'check-red-tests-fail'];
  const later = Date.parse(ended) + 10000;
  expect(stepPills(round, 'active', plan, ended, later)).toEqual([
    { id: 'write-red-tests', label: 'Writing the failing tests', state: 'open', time: '52s' },
    { id: 'check-red-tests-fail', label: 'Checking the new tests fail', state: 'plan', time: '' },
  ]);
  expect(stepPills(round, 'failed', plan, ended, later)[0].time).toBe('failed at 42s');
  expect(stepPills(round, 'active', ['check-agent', ...plan], ended, later).map(pill => pill.id)).toEqual(plan);
  const closed = { ...round, ended, steps: [{ ...step, ended }] };
  expect(stepPills(closed, 'failed', plan, '', later)[0]).toEqual({ id: 'write-red-tests', label: 'Writing the failing tests', state: 'cut', time: 'failed at 42s' });
  expect(stepPills(closed, 'done', [], '', later)[0]).toEqual({ id: 'write-red-tests', label: 'Writing the failing tests', state: 'done', time: '42s' });
  // a step with a detail reads it after the label; a record from a newer version keeps its own words
  const detailed = { ...closed, steps: [{ id: 'push-with-lease', detail: '3 commits', started, ended }, { id: 'from-later', label: 'Doing more', started: ended, ended }] };
  expect(stepPills(detailed, 'done', [], '', later).map(pill => pill.label)).toEqual(['Pushing with the lease: 3 commits', 'Doing more']);
});

describe('Implement attempt steps', () => {
  const at = (seconds: number) => new Date(seconds * 1000).toISOString();
  const step = (id: string, start: number, end: number | null): StepSpan => ({
    id, started: at(start), ended: end === null ? null : at(end),
  });
  const before = [step('install-deps', 0, 1), step('check-agent', 1, 2), step('run-baseline', 2, 3)];
  const first = [step('implement', 3, 124), step('check-tests-unchanged', 124, 128), step('run-unit-tests', 128, 193)];
  const second = [step('implement', 193, null)];
  const round = { started: at(0), ended: null, steps: [...before, ...first, ...second] };
  const failed = attempt({ at: at(124), exitCode: 0, tokens: 820000, gate: { failing: ['a', 'b'], warnings: [] } });
  const live = attempt({ at: at(193), running: true, exitCode: 0, tokens: null });
  const plan = ['implement', 'check-tests-unchanged', 'run-unit-tests', 'run-lint'];

  test('splits only when every agent start has a corresponding attempt', () => {
    expect(beforeAttemptPlan(['install-deps', ...plan])).toEqual(['install-deps']);
    expect(attemptSteps(round, [failed, live])).toEqual({ before, perAttempt: [first, second] });
    expect(attemptSteps(round, [failed])).toBeNull();
    expect(attemptSteps({ ...round, steps: before }, [failed])).toBeNull();
  });
  test('a gate gives the unit tests their failing count, and only Implementing has tokens', () => {
    expect(attemptPills(first, failed, false, 'active', 231000)).toEqual([
      { id: 'implement', label: 'Implementing', state: 'ok', time: '2m 01s', tokens: 820000 },
      { id: 'check-tests-unchanged', label: 'Tests unchanged', state: 'ok', time: '4s' },
      { id: 'run-unit-tests', label: 'Unit tests · 2 failing', state: 'bad', time: '' },
    ]);
    // with the full suite in CI, the gate runs the red tests: they carry the failing count
    const red = [first[0], first[1], step('run-red-tests', 128, 193)];
    expect(attemptPills(red, failed, false, 'active', 231000)[2]).toEqual({ id: 'run-red-tests', label: 'Red tests · 2 failing', state: 'bad', time: '' });
    expect(backToImplementText(failed, red)).toBe('↩ Back to Implementing: 2 red tests failed');
    expect(attemptPills(first, attempt(), false, 'active', 231000)[0].state).toBe('bad');
    expect(backToImplementText(failed, first)).toBe('↩ Back to Implementing: 2 unit tests failed');
  });
  test('a step recorded as failed shows failed with why, not a tick, in the attempt row and the step list', () => {
    const ci = { ...step('run-full-suite-in-ci', 128, 193), failed: 'could not run: PR #198 conflicts with main' };
    expect(attemptPills([first[0], ci], attempt(), false, 'active', 231000)[1])
      .toMatchObject({ id: 'run-full-suite-in-ci', label: 'Full suite in CI · could not run: PR #198 conflicts with main', state: 'bad' });
    const r = { started: at(0), ended: null, steps: [ci, step('resolve-pr-conflicts', 193, null)] };
    expect(stepPills(r, 'active', [], at(231), 0)[0])
      .toMatchObject({ id: 'run-full-suite-in-ci', label: 'Running the full suite in CI · could not run: PR #198 conflicts with main', state: 'bad' });
  });
  test('the open attempt counts up and previews only the remaining planned steps', () => {
    const row = attemptRowDetails({ n: 4, attempt: live }, second, true, 'active', null, 231000, plan, 'off', 5);
    expect(row).toMatchObject({ title: 'Attempt 4 of 5', duration: 'running · 0:38', money: '' });
    expect(row.pills).toEqual([
      { id: 'implement', label: 'Implementing', state: 'live', time: '0:38' },
      { id: 'check-tests-unchanged', label: 'Tests unchanged', state: 'todo', time: '' },
      { id: 'run-unit-tests', label: 'Unit tests', state: 'todo', time: '' },
      { id: 'run-lint', label: 'Lint', state: 'todo', time: '' },
    ]);
    const checks = [...first.slice(0, 2), step('run-unit-tests', 128, null)];
    const checking = attemptRowDetails({ n: 1, attempt: attempt({ exitCode: 0 }) }, checks, true, 'active', null, 138000, plan, 'off');
    expect(checking.duration).toBe('running · 2:15');
    expect(checking.pills.slice(-2).map(p => p.state)).toEqual(['live', 'todo']);
  });
  test('a cut last step freezes at the round end and has no planned successors', () => {
    const row = attemptRowDetails({ n: 2, attempt: live }, second, true, 'paused', at(236), 300000, plan, 'tokens', 5);
    expect(row).toMatchObject({ title: 'Attempt 2', duration: '43s', pills: [
      { id: 'implement', label: 'Implementing', state: 'cut', time: 'stopped at 0:43' },
    ] });
  });
  test('attempt duration includes the checks and uses a recorded boundary when supplied', () => {
    expect(attemptDuration(failed, first, 231000)).toBe(190);
    expect(attemptDuration(failed, first, 231000, at(203))).toBe(200);
    expect(attemptDuration(failed, [], 231000)).toBeNull();
  });
});

describe('Implement tile marks', () => {
  const round = (extra: Partial<StageRound> = {}): StageRound => ({ started: '2026-11-28T10:00:00Z', ended: '2026-11-28T10:01:00Z', steps: [], ...extra });
  test('a stage with many rounds shows the newest five and folds the rest into a count', () => {
    const rounds = Array.from({ length: 11 }, (_, i) => round({ cause: 'error', started: `2026-11-28T1${i % 10}:00:00Z` }));
    const groups = attemptGroups(rounds, [], 4);
    const { folded, shown } = shownGroups(groups);
    expect(folded).toBe(6);
    expect(shown).toEqual(groups.slice(6));
    expect(shownGroups(groups.slice(0, 5))).toEqual({ folded: 0, shown: groups.slice(0, 5) });
  });
});
