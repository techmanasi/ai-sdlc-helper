// An agent declared in the user's config folder can be named, run and listed like a built-in one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { HARNESS_IDS, fileErrors, forceOf } from '../src/config/settings.js';
import { loadDeclaredAgents } from '../src/pipeline/harness/declared.js';
import { defaultRegistry } from '../src/pipeline/harness/registry.js';
import { stageModel } from '../src/pipeline/models.js';

const config = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-declared-'));
const dir = path.join(config, 'harnesses');
fs.mkdirSync(dir);
const manifest = { schemaVersion: '1', id: 'mine', name: 'My Agent', binary: 'mine', flags: { prompt: '-p', modelFlag: '-m' }, models: [{ id: 'm1', name: 'M1' }], detection: {}, outputMapping: {} };
fs.writeFileSync(path.join(dir, 'mine.json'), JSON.stringify(manifest));
fs.writeFileSync(path.join(dir, 'broken.json'), '{');
fs.writeFileSync(path.join(dir, 'taken.json'), JSON.stringify({ ...manifest, id: 'claude' }));
fs.writeFileSync(path.join(dir, 'code.js'), 'throw new Error("a script in this folder was imported");');

afterAll(() => { defaultRegistry.unregister('mine'); HARNESS_IDS.splice(HARNESS_IDS.indexOf('mine'), 1); });

test('a manifest is registered and accepted; a bad one is named, a script is ignored', () => {
  const warnings = loadDeclaredAgents({ AI_SDLC_HELPER_CONFIG_DIR: config });
  expect(warnings).toEqual([expect.stringContaining('broken.json is not used'), expect.stringContaining('"claude" is a built-in agent')]);
  expect(defaultRegistry.get('claude')!.name).toBe('Anthropic Claude Code');
  expect(fileErrors({ agent: { harness: 'mine', stages: { plan: { harness: 'mine' } } } })).toEqual([]);
  expect(forceOf(() => undefined, { SDLC_FORCE_AGENT: 'mine' }).problem).toBeNull();
  const sm = stageModel('spec', { env: {}, registryFile: path.join(config, 'models.json'), project: () => ({ harness: 'mine', model: 'm1' }) });
  expect(defaultRegistry.get('mine')!.compileStageArgs({ prompt: 'go', model: sm.model, allowedCommands: [] } as never).args).toEqual(['-p', 'go', '-m', 'm1']);
});

test('no folder, no warnings', () => {
  expect(loadDeclaredAgents({ AI_SDLC_HELPER_CONFIG_DIR: path.join(config, 'none') })).toEqual([]);
});
