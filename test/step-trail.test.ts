import { describe, expect, it } from 'vitest';
import { stepTrail } from '../web/ui/src/stepTrail.js';
import { stepOf } from '../src/runs/view.js';

describe('the live status trail above the stage tiles', () => {
  const record = { harness: 'agy', harnessModel: 'gemini-4-hydrogen-medium' };

  it('names stage, step, agent and model while an agent step runs', () => {
    expect(stepTrail({ stage: 'Implement', step: 'Implementing', stepKey: 'agent', record }))
      .toEqual(['Implement', 'Implementing', 'agy', 'gemini-4-hydrogen-medium']);
    expect(stepTrail({ stage: 'Plan', step: 'Checking the agent can run', stepKey: 'agent-check', record: { harness: 'claude' }, model: 'opus' }))
      .toEqual(['Plan', 'Checking the agent can run', 'claude', 'opus']);
  });

  it('leaves out the agent and model on a step that runs none, and any part that is empty', () => {
    expect(stepTrail({ stage: 'Implement', step: 'Running the unit tests', stepKey: 'tests', record }))
      .toEqual(['Implement', 'Running the unit tests']);
    expect(stepTrail({ stage: 'Implement', step: 'Implementing', stepKey: 'agent', record: { harness: 'agy' } })).toEqual(['Implement', 'Implementing', 'agy']);
    // a status file from before steps were named shows no agent
    expect(stepTrail({ stage: 'Implement', step: 'Implementing', record })).toEqual(['Implement', 'Implementing']);
    expect(stepTrail({ stage: '', step: 'Installing dependencies' })).toEqual(['Installing dependencies']);
  });

  it("reads the step's key from status.json when it is there", () => {
    const step = { i: 6, n: 8, label: 'Running the unit tests', started: '2026-11-30T06:17:05.791Z' };
    expect(stepOf({ ...step, key: 'tests' })).toEqual({ step: { ...step, key: 'tests' } });
    expect(stepOf(step)).toEqual({ step });
  });
});
