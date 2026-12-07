// A save or a start is refused for the same agent, model and effort a run would refuse.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { choosesAgent, keepSetupError, saveProblems, startProblems } from '../src/config/agent-check.js';

const project = (agent: object = { harness: 'claude' }): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-agent-check-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(dir, 'sdlc.config.json'), JSON.stringify({ agent }));
  fs.mkdirSync(path.join(dir, 'Docs/backlog/item'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Docs/backlog/item/brief.md'), 'x');
  return dir;
};
const env = { HOME: os.tmpdir(), PATH: '' };

describe('saving agent settings', () => {
  test('claude with an effort it does not take is refused, once for all stages', async () => {
    const lines = await saveProblems({}, { effort: 'ultra' }, env);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/invalid effort 'ultra' for stage spec .*and \d+ more stages/);
  });

  test('an unknown Claude model is refused; another stage on a known one is not', async () => {
    const lines = await saveProblems({}, { stages: { plan: { model: 'no-such-model' } } }, env);
    expect(lines).toEqual([expect.stringContaining("stage plan: model 'no-such-model' is not a Claude model")]);
  });

  test('a problem that was already there does not block another change', async () => {
    const old = { stages: { plan: { model: 'no-such-model' } } };
    expect(await saveProblems(old, { ...old, effort: 'low' }, env)).toEqual([]);
  });

  test('a provider model needs no key to be saved, and run variables do not count', async () => {
    expect(await saveProblems({}, { model: 'openrouter/openai/gpt-5' }, { ...env, MODEL_SPEC: 'nope' })).toEqual([]);
  });
});

describe('starting with chosen values', () => {
  test.each([
    [{ SDLC_FORCE_AGENT: 'bogus' }, 'SDLC_FORCE_AGENT must be one of'],
    [{ SDLC_FORCE_EFFORT: 'bogus' }, 'SDLC_FORCE_EFFORT must be one of'],
    [{ AGENT_SPEC: 'bogus' }, 'AGENT_SPEC must be one of'],
    [{ SDLC_FORCE_MODEL: 'no-such-model' }, 'is not a Claude model'],
    [{ EFFORT_PLAN: 'ultra' }, "invalid effort 'ultra' for stage plan"],
  ])('%j is refused', async (extra, said) => {
    expect(choosesAgent(extra)).toBe(true);
    expect((await startProblems(project(), { ...env, ...extra })).join('\n')).toContain(said);
  });

  test('a valid choice passes, and a choice for a stage before the start is not checked', async () => {
    expect(await startProblems(project(), { ...env, SDLC_FORCE_MODEL: 'sonnet' })).toEqual([]);
    expect(await startProblems(project(), { ...env, MODEL_SPEC: 'nope' }, 'implement')).toEqual([]);
    expect(choosesAgent({ SDLC_CREATE_PR: '1' })).toBe(false);
  });
});

test('a refused start is kept in the item errors.log', () => {
  const dir = project();
  keepSetupError(dir, 'item', 'ERROR: bad choice');
  expect(fs.readFileSync(path.join(dir, 'Docs/backlog/item/logs/errors.log'), 'utf8')).toContain('ERROR: bad choice');
});
