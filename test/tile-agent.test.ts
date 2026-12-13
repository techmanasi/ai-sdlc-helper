import { describe, expect, it } from 'vitest';
import { stageAgentSetting, tileAgentText } from '../web/ui/src/tileAgent.js';

describe('the agent and model on a stage tile', () => {
  it('names the agent and model of the last round that ran', () => {
    const rounds = [{ agent: 'claude', model: 'opus' }, { agent: 'agy', model: 'gemini-4-hydrogen-medium' }, {}];
    expect(tileAgentText({ key: 'implement', rounds, models: { implement: { model: 'opus', effort: 'high', harness: 'claude', harnessModel: 'opus' } } }))
      .toBe('agy · gemini-4-hydrogen-medium');
  });

  it('shows pending picks until the stage is running, including a return to the configured agent', () => {
    const input = { key: 'implement', rounds: [{ agent: 'claude', model: 'sonnet' }], setting: { harness: 'codex', model: 'gpt-5' } };
    const pick = { harness: 'agy', model: 'gemini' };
    expect(tileAgentText({ ...input, pick })).toBe('agy · gemini');
    expect(tileAgentText({ ...input, pick: { harness: 'agy' } })).toBe('agy · default');
    expect(tileAgentText({ ...input, pick: { harness: '', model: 'o3' } })).toBe('codex · o3');
    expect(tileAgentText({ ...input, pick: {} })).toBe('codex · default');
    expect(tileAgentText({ ...input, pick, running: true })).toBe('claude · sonnet');
  });

  it('before a stage runs, names the agent and model the run recorded for it', () => {
    expect(tileAgentText({ key: 'plan', models: { plan: { model: 'opus', effort: 'medium', harness: 'codex', harnessModel: 'gpt-6.1-sol' } } }))
      .toBe('codex · gpt-6.1-sol');
    expect(tileAgentText({ key: 'plan', models: { plan: { model: 'opus', effort: 'medium', harness: 'agy', harnessModel: '' } } }))
      .toBe('agy · default');
  });

  it('on an older run that recorded models only, takes the agent from the settings', () => {
    const models = { spec: { model: 'opus', effort: 'medium' } };
    expect(tileAgentText({ key: 'spec', models })).toBe('claude · opus');
    expect(tileAgentText({ key: 'spec', models, setting: { harness: 'agy' } })).toBe('agy · default');
    expect(tileAgentText({ key: 'spec', models, setting: { harness: 'opencode', model: 'opencode/gemini-4-carbon' } })).toBe('opencode · opencode/gemini-4-carbon');
  });

  it('with no record at all, shows the setting, and Finalise runs no agent', () => {
    expect(tileAgentText({ key: 'red-tests', setting: { harness: 'codex', model: 'gpt-6.1-sol' } })).toBe('codex · gpt-6.1-sol');
    expect(tileAgentText({ key: 'red-tests' })).toBe('claude · default');
    expect(tileAgentText({ key: 'finalise', rounds: [{ agent: 'claude', model: 'opus' }] })).toBe('no agent');
  });

  it('counts the further reviewers of Review', () => {
    const models = {
      review: { model: 'opus', effort: 'medium', harness: 'claude', harnessModel: 'opus' },
      'review-2': { model: 'sonnet', effort: 'medium' }, 'review-3': { model: 'haiku', effort: 'medium' },
      'review-summary': { model: 'haiku', effort: 'medium' },
    };
    expect(tileAgentText({ key: 'review', models })).toBe('claude · opus +2');
  });

  it("reads a stage's setting from its own entry, else the project's", () => {
    const agent = { harness: 'claude', model: 'opus', stages: { implement: { harness: 'agy' }, plan: { model: 'sonnet' } } };
    expect(stageAgentSetting(agent, 'implement')).toEqual({ harness: 'agy' });
    expect(stageAgentSetting(agent, 'plan')).toEqual({ harness: 'claude', model: 'sonnet' });
    expect(stageAgentSetting(agent, 'spec')).toEqual({ harness: 'claude', model: 'opus' });
    expect(stageAgentSetting(undefined, 'spec')).toEqual({});
    // Claude with no model of its own runs the stage default; another agent is left to its own default.
    const defaults = { 'red-tests': { model: 'sonnet' }, implement: { model: 'sonnet' } };
    expect(stageAgentSetting({ harness: 'claude', stages: {} }, 'red-tests', defaults)).toEqual({ harness: 'claude', model: 'sonnet' });
    expect(stageAgentSetting(undefined, 'red-tests', defaults)).toEqual({ model: 'sonnet' });
    expect(stageAgentSetting(agent, 'implement', defaults)).toEqual({ harness: 'agy' });
  });
});
