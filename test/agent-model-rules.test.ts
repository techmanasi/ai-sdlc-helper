// What a stage is recorded and launched with must be what its agent receives.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { claudeModelProblem } from '../src/config/claude-models.js';
import { resolve } from '../src/config/settings.js';
import { defaultRegistry } from '../src/pipeline/harness/registry.js';
import { modelFlags, stageModel, validateStageCatalogs, type ModelEnv } from '../src/pipeline/models.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-model-rules-'));
const menv = (project: { harness?: string; model?: string; effort?: string }, env: NodeJS.ProcessEnv = {}): ModelEnv =>
  ({ env, registryFile: path.join(dir, 'models.json'), project: () => project });

describe('another agent with no model set', () => {
  test.each(['codex', 'agy', 'opencode'])('%s is recorded with no model, never a Claude one', harness => {
    const sm = stageModel('spec', menv({ harness }));
    expect([sm.model, sm.effort]).toEqual(['', '']);
    expect(modelFlags(sm)).toEqual([]);
  });

  test('opencode cannot take an effort without a model: said, and not recorded', async () => {
    const env = menv({ harness: 'opencode', effort: 'high' });
    const warn = vi.fn();
    await validateStageCatalogs(env, undefined, warn);
    expect(stageModel('spec', env).effort).toBe('');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("takes effort 'high' only with a model"));
  });
});

describe('Claude model names', () => {
  test.each(['opus', 'sonnet', 'haiku', 'fable', 'best', 'opusplan', 'default', 'opus[1m]',
    'claude-sonnet-5-5', 'claude-opus-4-6[1m]', 'claude-haiku-4-5-20251001', 'claude-3-5-sonnet-20241022', 'claude-3-7-sonnet-latest'])('%s is accepted', model => {
    expect(claudeModelProblem(model, {})).toBeNull();
  });

  test.each(['no-such-model', 'sonet', 'claude-sonet-5', 'claude-sonnet', 'gpt-6-sol'])('%s is refused when a stage resolves', model => {
    expect(() => stageModel('spec', menv({ model }))).toThrow(`ERROR: stage spec: model '${model}' is not a Claude model`);
  });

  test.each(['ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'])('%s: the deployment names its own models', name => {
    expect(stageModel('spec', menv({ model: 'my-deployment' }, { [name]: '1' })).model).toBe('my-deployment');
  });

  test('every listed model takes an effort and carries no version number', async () => {
    const claude = defaultRegistry.get('claude')!;
    claude.invalidateModels?.();
    const listed = await claude.listModels({});
    expect(listed.map(m => m.id)).toEqual(['opus', 'sonnet', 'haiku', 'fable']);
    expect(listed.every(m => m.supportsEffort && !/\d/.test(m.name))).toBe(true);
  });
});

test('an unknown SDLC_AGENT is refused instead of running claude', () => {
  const { config, errors } = resolve(dir, { env: { SDLC_AGENT: 'bogus' } });
  expect(config).toBeNull();
  expect(errors.join('\n')).toContain('SDLC_AGENT: must be one of claude, agy, codex, opencode (got "bogus")');
});

test('listing agy models does not block the process', async () => {
  const bin = path.join(dir, 'agy');
  fs.writeFileSync(bin, '#!/bin/sh\n[ "$1" = models ] && sleep 1 && printf "m-1\\tModel 1\\n"\n', { mode: 0o755 });
  const agy = defaultRegistry.get('agy')!;
  agy.invalidateModels?.();
  let ticked = false;
  setTimeout(() => { ticked = true; }, 50);
  const listed = await agy.listModels({ AGY: bin, PATH: process.env.PATH });
  agy.invalidateModels?.();
  expect(ticked).toBe(true);
  expect(listed.map(m => m.id)).toEqual(['m-1']);
});
