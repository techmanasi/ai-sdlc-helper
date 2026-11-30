import { describe, expect, it } from 'vitest';
import { stepTrail } from '../web/ui/src/stepTrail.js';
import { stepOf } from '../src/runs/view.js';

describe('the live status trail above the stage tiles', () => {
  const record = { harness: 'agy', harnessModel: 'gemini-4-hydrogen-medium' };

  it('names stage, step, agent and model while an agent step runs', () => {
    expect(stepTrail({ stage: 'Implement', step: 'Implementing', stepId: 'implement', record }))
      .toEqual(['Implement', 'Implementing', 'agy', 'gemini-4-hydrogen-medium']);
    expect(stepTrail({ stage: 'Plan', step: 'Checking the agent can run', stepId: 'check-agent', record: { harness: 'claude' }, model: 'opus' }))
      .toEqual(['Plan', 'Checking the agent can run', 'claude', 'opus']);
  });

  it('leaves out the agent and model on a step that runs none, and any part that is empty', () => {
    expect(stepTrail({ stage: 'Implement', step: 'Running the unit tests', stepId: 'run-unit-tests', record }))
      .toEqual(['Implement', 'Running the unit tests']);
    expect(stepTrail({ stage: 'Implement', step: 'Implementing', stepId: 'implement', record: { harness: 'agy' } })).toEqual(['Implement', 'Implementing', 'agy']);
    // a status file from before steps were named shows no agent
    expect(stepTrail({ stage: 'Implement', step: 'Implementing', record })).toEqual(['Implement', 'Implementing']);
    expect(stepTrail({ stage: '', step: 'Installing dependencies' })).toEqual(['Installing dependencies']);
  });

  it('reads the step id from status.json, and maps a status file from before the ids', () => {
    const at = { i: 6, n: 8, started: '2026-11-30T06:17:05.791Z' };
    expect(stepOf({ ...at, id: 'run-unit-tests' }, 'Implement')).toEqual({ step: { ...at, id: 'run-unit-tests' } });
    expect(stepOf({ ...at, key: 'tests', label: 'Running the unit tests' }, 'Implement')).toEqual({ step: { ...at, id: 'run-unit-tests' } });
    expect(stepOf({ ...at, key: 'push', label: 'Pushing with the lease: 3 commits' }, 'Resolve conflicts'))
      .toEqual({ step: { ...at, id: 'push-with-lease', detail: '3 commits' } });
    // a step this version does not know keeps the words its record carries
    expect(stepOf({ ...at, label: 'Doing something new' })).toEqual({ step: { ...at, id: '', label: 'Doing something new' } });
  });
});
