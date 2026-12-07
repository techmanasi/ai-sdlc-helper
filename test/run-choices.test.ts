// What was chosen when a run started is used again by retry, resume and restart until it is changed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { choicesIn, mergeChoices } from '../src/runs/choices.js';
import { readRunOptions, saveRunOptions } from '../src/runs/options.js';
import { withCleared, withoutChoices, withSavedRows } from '../web/ui/src/runChoices.js';

describe('choices kept with a run', () => {
  test('only agent, model and effort of real stages are choices', () => {
    expect(choicesIn({ AGENT_SPEC: 'codex', MODEL_RED_TESTS: 'x', SDLC_FORCE_EFFORT: 'low', MODEL_PATH: '/m', SDLC_CREATE_PR: '1' }))
      .toEqual({ AGENT_SPEC: 'codex', MODEL_RED_TESTS: 'x', SDLC_FORCE_EFFORT: 'low' });
  });

  test('a launch with no choice keeps them all; a change replaces that stage only; empty takes it back', () => {
    const saved = { AGENT_SPEC: 'codex', MODEL_SPEC: 'gpt', AGENT_PLAN: 'agy', SDLC_FORCE_EFFORT: 'low' };
    expect(mergeChoices(saved, {})).toEqual(saved);
    expect(mergeChoices(saved, { AGENT_SPEC: 'claude' })).toEqual({ AGENT_SPEC: 'claude', AGENT_PLAN: 'agy', SDLC_FORCE_EFFORT: 'low' });
    expect(mergeChoices(saved, { AGENT_SPEC: '', MODEL_SPEC: '', SDLC_FORCE_EFFORT: '' })).toEqual({ AGENT_PLAN: 'agy' });
  });

  test('saving choices keeps the auto-accept choice, and the other way round', () => {
    const reg = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-choices-'));
    saveRunOptions(reg, 'item', { autoAccept: true });
    saveRunOptions(reg, 'item', { choices: { AGENT_SPEC: 'codex' } });
    saveRunOptions(reg, 'item', { autoAccept: false });
    expect(readRunOptions(reg, 'item')).toEqual({ autoAccept: false, choices: { AGENT_SPEC: 'codex' } });
  });
});

describe('the run page', () => {
  const saved = { AGENT_SPEC: 'codex' };

  test('shows the kept choice in place of what the browser held for that stage', () => {
    expect(withSavedRows([['MODEL_SPEC', 'opus'], ['MODEL_PLAN', 'haiku']], saved)).toEqual([['MODEL_PLAN', 'haiku'], ['AGENT_SPEC', 'codex']]);
    const same: [string, string][] = [['AGENT_SPEC', 'codex']];
    expect(withSavedRows(same, saved)).toBe(same);
    expect(withSavedRows(same, undefined)).toBe(same);
  });

  test('sends a cleared choice as empty', () => {
    expect(withCleared({}, saved)).toEqual({ AGENT_SPEC: '' });
    expect(withCleared({ AGENT_SPEC: 'agy' }, saved)).toEqual({ AGENT_SPEC: 'agy' });
  });
});

describe('discard', () => {
  test('drops the agent, model and effort the browser held, and keeps other variables', () => {
    expect(withoutChoices([['MODEL_IMPLEMENT', 'm'], ['SDLC_FORCE_AGENT', 'codex'], ['EFFORT_TEST_REPAIR', 'low'], ['SDLC_ON_ATTEMPT', '1']]))
      .toEqual([['SDLC_ON_ATTEMPT', '1']]);
  });
});
