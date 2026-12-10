import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { snapshot } from '../src/changes/index.js';
import { Git } from '../src/pipeline/git.js';
import { envModels, providerEnv, resolveProvider, stageModel, stageModels, validateStageCatalogs, type ModelEnv } from '../src/pipeline/models.js';
import { manualInput, renderPrompt } from '../src/pipeline/prompts.js';
import { finalise } from '../src/pipeline/finalise.js';
import { Status } from '../src/pipeline/status.js';
import os from 'node:os';
import { registryDir } from '../src/runs/records.js';
import { runOptionsFile, saveRunOptions } from '../src/runs/options.js';
import { autoAcceptLine, autoAcceptQuestions, formatCheckFailures, isAutoAccept } from '../src/pipeline/stages.js';
import type { AgentRequest } from '../src/pipeline/agent.js';
import { DeclarativeHarness } from '../src/pipeline/harness/declarative.js';
import { CodexHarness, CodexModelCatalogAdapter } from '../src/pipeline/harness/codex.js';
import { defaultRegistry } from '../src/pipeline/harness/registry.js';
import type { AgentHarness, HarnessModel } from '../src/pipeline/harness/types.js';
import type { HarnessName } from '../src/config/settings.js';
import { tmp, write } from './helpers.js';
import { DOCS, SLUG, fixture, pipeline, read, statusOf } from './pipeline-fixture.js';

afterEach(() => new Promise<void>(resolve => { setImmediate(resolve); }));
vi.setConfig({ testTimeout: 300_000 });

const PROVIDER_ENV = {
  SDLC_PROVIDERS: 'openrouter, local',
  SDLC_PROVIDER_OPENROUTER_ENDPOINT: 'https://gw.example/api',
  SDLC_PROVIDER_OPENROUTER_API_KEY: 'sk-secret-1',
  SDLC_PROVIDER_OPENROUTER_MODELS: 'openai/gpt-5,google/gemini-2.5-pro',
  SDLC_PROVIDER_LOCAL_ENDPOINT: 'http://localhost:4000',
  SDLC_PROVIDER_LOCAL_API_KEY: 'sk-local',
  SDLC_PROVIDER_LOCAL_MODELS: 'llama3:8b',
  SDLC_PROVIDER_LOCAL_EFFORT: 'yes',
};
const KEY = 'sk-reg-secret-1';
const REG = { reg: { endpoint: 'https://reg.example/api', api_key_env: 'REG_KEY', models: ['m1', 'org/m2'], effort: false } };

const regDir = () => tmp('sdlc-reg-');
const menv = (env: NodeJS.ProcessEnv, providers?: unknown, fromFile = {}): ModelEnv => {
  const file = path.join(regDir(), 'models.json');
  if (providers !== undefined) fs.writeFileSync(file, typeof providers === 'string' ? providers : JSON.stringify({ providers }));
  return { env, fromFile, registryFile: file };
};
const errorOf = (fn: () => unknown): string => { try { fn(); return ''; } catch (e) { return (e as Error).message; } };
const brief = (p: { active: boolean; model: string; endpoint: string; key: string; effortFlag: boolean }) => `${p.active ? 1 : 0}|${p.model}|${p.endpoint}|${p.key}|${p.effortFlag ? 1 : 0}`;

describe('model and provider resolution', () => {
  test('an Anthropic model needs nothing; provider/model splits on the first slash; _EFFORT=yes passes --effort', () => {
    expect(brief(resolveProvider('opus', 'review', menv(PROVIDER_ENV)))).toBe('0|opus|||1');
    expect(brief(resolveProvider('openrouter/openai/gpt-5', 'implement', menv(PROVIDER_ENV)))).toBe('1|openai/gpt-5|https://gw.example/api|sk-secret-1|0');
    expect(resolveProvider('local/llama3:8b', 'implement', menv(PROVIDER_ENV)).effortFlag).toBe(true);
  });

  test('an unlisted provider or model, and a provider without endpoint or key, say what to configure', () => {
    expect(errorOf(() => resolveProvider('acme/foo', 'plan', menv(PROVIDER_ENV)))).toBe("ERROR: model 'acme/foo' (stage plan): provider 'acme' is not listed in SDLC_PROVIDERS (see .env.example)");
    expect(errorOf(() => resolveProvider('openrouter/other', 'plan', menv(PROVIDER_ENV))))
      .toBe("ERROR: model 'other' (stage plan) is not in SDLC_PROVIDER_OPENROUTER_MODELS (allowed: openai/gpt-5,google/gemini-2.5-pro)");
    expect(errorOf(() => resolveProvider('openrouter/openai/gpt-5', 'plan', menv({ ...PROVIDER_ENV, SDLC_PROVIDER_OPENROUTER_API_KEY: '' }))))
      .toBe('ERROR: provider \'openrouter\' (stage plan) needs SDLC_PROVIDER_OPENROUTER_ENDPOINT and SDLC_PROVIDER_OPENROUTER_API_KEY');
  });

  test('the registry wins as a whole for a provider it lists; its key comes from the variable it names, never from .env', () => {
    expect(brief(resolveProvider('reg/org/m2', 'implement', menv({ REG_KEY: KEY }, REG)))).toBe(`1|org/m2|https://reg.example/api|${KEY}|0`);
    expect(resolveProvider('reg/m1', 'implement', menv({ REG_KEY: KEY }, { reg: { ...REG.reg, effort: true } })).effortFlag).toBe(true);
    const both = { REG_KEY: KEY, SDLC_PROVIDERS: 'openrouter', SDLC_PROVIDER_OPENROUTER_ENDPOINT: 'https://env.example', SDLC_PROVIDER_OPENROUTER_API_KEY: 'sk-env', SDLC_PROVIDER_OPENROUTER_MODELS: 'only-env' };
    const reg = { openrouter: { ...REG.reg, models: ['only-reg'] } };
    expect(brief(resolveProvider('openrouter/only-reg', 'plan', menv(both, reg)))).toBe(`1|only-reg|https://reg.example/api|${KEY}|0`);
    expect(errorOf(() => resolveProvider('openrouter/only-env', 'plan', menv(both, reg)))).toContain("model 'only-env' (stage plan) is not in the registry models of provider 'openrouter' (allowed: only-reg)");
    for (const env of [{}, { REG_KEY: '' }]) {
      expect(errorOf(() => resolveProvider('reg/m1', 'implement', menv(env, REG))))
        .toBe("ERROR: provider 'reg' (stage implement): key variable REG_KEY is not set in the environment (export it; .env is not read for a registry provider)");
    }
    expect(errorOf(() => resolveProvider('reg/m1', 'implement', menv({}, REG, { REG_KEY: KEY })))).toContain('REG_KEY is not set');
  });

  test('a broken registry fails the run at the start and on any provider model; Anthropic models never read it', () => {
    const broken = menv({}, '{ broken');
    expect(errorOf(() => stageModels(broken))).toBe(`${broken.registryFile}: not valid JSON`);
    expect(errorOf(() => resolveProvider('reg/m1', 'plan', broken))).toBe(`ERROR: model registry: ${broken.registryFile}: not valid JSON`);
    expect(resolveProvider('sonnet', 'plan', broken).model).toBe('sonnet');
    expect(stageModels(menv({}))).toMatchObject({ spec: { model: 'opus', effort: 'medium' }, 'test-audit': { model: 'opus', effort: 'medium' } });
  });

  test('stage values win over SDLC_MODEL/SDLC_EFFORT, which win over the defaults; a bad effort is refused', () => {
    const env = { SDLC_MODEL: 'haiku', SDLC_EFFORT: 'low', MODEL_RED_TESTS: 'opus', EFFORT_TEST_AUDIT: 'max' };
    expect([stageModel('red-tests', menv(env)), stageModel('test-audit', menv(env))].map(s => `${s.model} ${s.effort}`)).toEqual(['opus low', 'haiku max']);
    expect(errorOf(() => stageModel('plan', menv({ EFFORT_PLAN: 'huge' })))).toBe("ERROR: invalid effort 'huge' for stage plan (use low, medium, high, xhigh or max)");
  });

  test('a harness that owns its models keeps a provider/model id; the claude harness still resolves providers', () => {
    const opencode = { ...menv({}), project: () => ({ harness: 'opencode', model: 'opencode/gemini-4-carbon', effort: 'high' }) };
    const sm = stageModel('spec', opencode);
    expect(`${sm.model} ${sm.effort}`).toBe('opencode/gemini-4-carbon high');
    expect(brief(sm.provider)).toBe('0|opencode/gemini-4-carbon|||1');
    expect(errorOf(() => stageModels(opencode))).toBe('');
    const claude = { ...menv({}), project: () => ({ harness: 'claude', model: 'opencode/gemini-4-carbon' }) };
    expect(errorOf(() => stageModel('spec', claude))).toBe("ERROR: model 'opencode/gemini-4-carbon' belongs to the opencode harness; stage spec runs on claude (set agent.stages.spec.harness, or pick a claude model)");
  });

  test('resuming starts validation at the requested stage', () => {
    expect(Object.keys(stageModels(menv({}), 'implement'))[0]).toBe('implement');
  });

  // A harness whose catalog is a fixture: no CLI or account is needed to know which models it runs.
  const fakeHarness = (models: HarnessModel[]): AgentHarness => ({
    id: 'catalog-fake',
    name: 'Fake Catalog',
    defaultBinary: 'fake',
    ownsModelIds: true,
    listModels: async () => models,
    detect: async () => ({ installed: false }),
    compileStageArgs: () => ({ command: 'fake', args: [], env: {} }),
    compileAuditArgs: () => ({ command: 'fake', args: [], env: {} }),
    parseOutput: () => ({ text: '', exitCode: 0, denials: [], rateLimitedUntil: null }),
  });
  const routed: HarnessModel[] = [{
    id: 'openrouter/openai/gpt-6.2-sol-pro', displayName: 'openai/gpt-6.2-sol-pro', name: 'GPT-6.2 Sol Pro',
    harness: 'opencode', supportsEffort: true, supportedEfforts: ['low', 'medium', 'high'], defaultEffort: 'medium', providerId: 'openrouter',
  }];
  const catalogEnv = (model: string, effort = 'high'): ModelEnv => ({
    ...menv({}),
    project: st => st === 'spec' ? { harness: 'catalog-fake' as HarnessName, model, effort } : { harness: 'claude' },
  });
  const withFake = async <T>(models: HarnessModel[], work: () => Promise<T>): Promise<T> => {
    defaultRegistry.register(fakeHarness(models));
    try { return await work(); } finally { defaultRegistry.unregister('catalog-fake'); }
  };

  test('catalog validation accepts a model named by its display name, as the picker stores it', async () => {
    await withFake(routed, async () => {
      const modelEnv = catalogEnv('openai/gpt-6.2-sol-pro');
      await validateStageCatalogs(modelEnv);
      // The config keeps the display name; the stage selection later resolves it to the provider-routed id.
      expect(stageModels(modelEnv).spec).toEqual({ model: 'openai/gpt-6.2-sol-pro', effort: 'high' });
    });
  });

  test('catalog validation checks the effort of the model a display name resolves to', async () => {
    await withFake(routed, async () => {
      const env = catalogEnv('openai/gpt-6.2-sol-pro', 'max');
      const warn = vi.fn();
      await validateStageCatalogs(env, undefined, warn);
      expect(stageModel('spec', env).effort).toBe('');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("'max' (supported: low, medium, high)"));
    });
  });

  const variants: HarnessModel[] = [
    { id: 'nvidia/thinker', name: 'Thinker', harness: 'opencode', supportsEffort: true, supportedEfforts: ['thinking', 'deep-focus'], providerId: 'nvidia' },
  ];

  test.each(['project', 'environment', 'force'])('omits an unsupported %s effort and warns once for each stage', async source => {
    await withFake(variants, async () => {
      const effort = 'medium';
      const modelEnv: ModelEnv = {
        ...menv(source === 'environment' ? { SDLC_EFFORT: effort } : {}),
        force: source === 'force' ? { effort } : {},
        project: () => ({ harness: 'catalog-fake', model: 'nvidia/thinker', effort: source === 'project' ? effort : undefined }),
      };
      const said: string[] = [];
      await validateStageCatalogs(modelEnv, undefined, line => said.push(line));
      for (const stage of ['spec', 'plan'] as const) {
        expect(stageModel(stage, modelEnv).effort).toBe('');
        expect(said.filter(line => line.startsWith(`stage ${stage}:`))).toEqual([
          `stage ${stage}: nvidia/thinker has no effort 'medium' (supported: thinking, deep-focus); it runs with the model's own default`,
        ]);
      }
    });
  });

  test('with nothing set, an agent with its own ids gets no effort and nothing is said; claude keeps its default', async () => {
    await withFake(variants, async () => {
      const modelEnv = catalogEnv('nvidia/thinker', '');
      const said: string[] = [];
      await validateStageCatalogs(modelEnv, undefined, line => said.push(line));
      expect(stageModel('spec', modelEnv).effort).toBe('');
      expect(said).toEqual([]);
    });
    expect(stageModel('spec', menv({})).effort).not.toBe('');
  });

  test("a model's own effort name is accepted for a harness with its own ids, and not for claude", async () => {
    await withFake(variants, async () => {
      const modelEnv = catalogEnv('nvidia/thinker', 'deep-focus');
      await validateStageCatalogs(modelEnv);
      expect(stageModels(modelEnv).spec).toEqual({ model: 'nvidia/thinker', effort: 'deep-focus' });
    });
    expect(errorOf(() => stageModel('plan', menv({ EFFORT_PLAN: 'thinking' })))).toBe("ERROR: invalid effort 'thinking' for stage plan (use low, medium, high, xhigh or max)");
  });

  test('a misspelt effort names both standard and model-specific choices', async () => {
    await withFake(variants, async () => {
      await expect(validateStageCatalogs(catalogEnv('nvidia/thinker', 'typo'))).rejects.toThrow(/invalid effort 'typo'.*ultra.*deep-focus/);
    });
  });

  test('an empty effort list omits even a standard effort', async () => {
    await withFake([{ ...variants[0], supportedEfforts: [] }], async () => {
      const env = catalogEnv('nvidia/thinker', 'high');
      const warn = vi.fn();
      await validateStageCatalogs(env, undefined, warn);
      expect(stageModel('spec', env).effort).toBe('');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("'high' (supported: none)"));
    });
  });

  test('declarative models distinguish fixed effort from unspecified support', async () => {
    const harness = new DeclarativeHarness({
      schemaVersion: '1', id: 'manifest', name: 'Manifest', binary: 'manifest', detection: {}, outputMapping: {},
      models: [{ id: 'fixed', name: 'Fixed', supportsEffort: false }, { id: 'unknown', name: 'Unknown' }],
      flags: { prompt: '-p', effortFlag: '--effort' },
    });
    defaultRegistry.register(harness);
    try {
      for (const model of ['fixed', 'unknown']) {
        const env = { ...menv({}), project: () => ({ harness: harness.id, model, effort: 'ultra' }) };
        await validateStageCatalogs(env);
        const args = harness.compileAuditArgs({ prompt: 'audit', ...stageModel('spec', env) }).args;
        expect(args.includes('--effort')).toBe(model === 'unknown');
        expect(args.includes('ultra')).toBe(model === 'unknown');
      }
    } finally { defaultRegistry.unregister(harness.id); }
  });

  test('Codex fallback warns once, accepts unlisted models and preserves effort on stand-ins', async () => {
    const original = defaultRegistry.get('codex')!;
    defaultRegistry.register(new CodexHarness(new CodexModelCatalogAdapter(async () => { throw new Error('offline'); }, async () => null)));
    try {
      const env: ModelEnv = { ...menv({}), project: stage => ({ harness: 'codex', model: stage === 'spec' ? 'future-model' : 'gpt-4o', effort: 'ultra' }) };
      const warn = vi.fn();
      await validateStageCatalogs(env, undefined, warn);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('offline'));
      expect(stageModel('plan', env).effort).toBe('ultra');
    } finally { defaultRegistry.register(original); }
  });

  test('a list that stands in for a failed discovery refuses no model, and the run warns with the reason', async () => {
    const modelEnv: ModelEnv = {
      ...menv({ PATH: '', AGY: '/missing/agy' }),
      project: st => st === 'implement' ? { harness: 'agy', model: 'gemini-4-hydrogen', effort: 'medium' } : { harness: 'claude' },
    };
    defaultRegistry.get('agy')!.invalidateModels?.();
    const said: string[] = [];
    await validateStageCatalogs(modelEnv, 'implement', l => said.push(l));
    expect(stageModel('implement', modelEnv).effort).toBe('medium');
    // An id that names its effort takes none, listed or not.
    const fixed: ModelEnv = { ...modelEnv, resolved: undefined, project: () => ({ harness: 'agy', model: 'gemini-4-hydrogen-medium', effort: 'high' }) };
    expect(stageModel('implement', fixed).effort).toBe('');
    expect(said.join('\n')).toMatch(/^WARNING: could not list the models of Google Antigravity CLI \('agy models' .*\): its models are not checked$/);
    defaultRegistry.get('agy')!.invalidateModels?.();
  });

  test('catalog validation refuses a display name two providers share and names their routed ids', async () => {
    const shared: HarnessModel[] = [
      { id: 'opencode/kimi-k3', displayName: 'kimi-k3', name: 'Kimi K3', harness: 'opencode', supportsEffort: false, providerId: 'opencode' },
      { id: 'opencode-go/kimi-k3', displayName: 'kimi-k3', name: 'Kimi K3', harness: 'opencode', supportsEffort: false, providerId: 'opencode-go' },
    ];
    await withFake(shared, async () => {
      const failure = await validateStageCatalogs(catalogEnv('kimi-k3')).catch((e: Error) => e.message);
      expect(failure).toBe("ERROR: model 'kimi-k3' (stage spec) is offered by several Fake Catalog providers: name the provider-routed id (opencode/kimi-k3, opencode-go/kimi-k3)");
    });
  });

  test('a model that belongs to another harness fails at the start, naming the stage, whatever source set it', () => {
    const mismatch = (stage: string, harness: string) =>
      `ERROR: model 'opencode/gemini-4-carbon' belongs to the opencode harness; stage ${stage} runs on ${harness} (set agent.stages.${stage}.harness, or pick a ${harness} model)`;
    // A stale stage entry: the harness changed, the model it was paired with did not.
    const stale = { ...menv({}), project: () => ({ harness: 'claude', model: 'opencode/gemini-4-carbon' }) };
    expect(errorOf(() => stageModel('test-repair', stale))).toBe(mismatch('test-repair', 'claude'));
    expect(errorOf(() => stageModel('implement', { ...menv({}), project: () => ({ harness: 'agy', model: 'opencode/gemini-4-carbon' }) }))).toBe(mismatch('implement', 'agy'));
    // An OpenCode provider id ("opencode-go") is OpenCode's too, without a harness id in front of it.
    expect(errorOf(() => stageModel('review', { ...menv({}), project: () => ({ harness: 'claude', model: 'opencode-go/kimi-k3.1-pro' }) })))
      .toBe("ERROR: model 'opencode-go/kimi-k3.1-pro' belongs to the opencode harness; stage review runs on claude (set agent.stages.review.harness, or pick a claude model)");
    expect(brief(stageModel('review', { ...menv({}), project: () => ({ harness: 'opencode', model: 'opencode-go/kimi-k3.1-pro', effort: 'high' }) }).provider))
      .toBe('0|opencode-go/kimi-k3.1-pro|||1');
    // The three sources that outrank the project's stage entry.
    expect(errorOf(() => stageModel('plan', { ...menv({}), force: { model: 'opencode/gemini-4-carbon' } }))).toBe(mismatch('plan', 'claude'));
    expect(errorOf(() => stageModel('plan', menv({ MODEL_PLAN: 'opencode/gemini-4-carbon' })))).toBe(mismatch('plan', 'claude'));
    expect(errorOf(() => stageModel('plan', menv({ SDLC_MODEL: 'opencode/gemini-4-carbon' })))).toBe(mismatch('plan', 'claude'));
    // Every stage is resolved at the start, so the stage named is the one whose setting is wrong.
    const mixed = { ...menv({}), project: (st: string) => (st === 'plan' ? { harness: 'codex', model: 'opencode/gemini-4-carbon' } : { harness: 'claude' }) };
    expect(errorOf(() => stageModels(mixed))).toBe(mismatch('plan', 'codex'));
    // A prefix that is not a harness id keeps the claude provider paths, registry first.
    expect(brief(stageModel('plan', { ...menv(PROVIDER_ENV), project: () => ({ harness: 'claude', model: 'openrouter/openai/gpt-5' }) }).provider))
      .toBe('1|openai/gpt-5|https://gw.example/api|sk-secret-1|0');
    expect(brief(stageModel('plan', { ...menv({ REG_KEY: KEY }, REG), project: () => ({ harness: 'claude', model: 'reg/org/m2' }) }).provider))
      .toBe(`1|org/m2|https://reg.example/api|${KEY}|0`);
    expect(brief(stageModel('review', { ...menv(PROVIDER_ENV), project: () => ({ harness: 'claude', model: 'opus' }) }).provider)).toBe('0|opus|||1');
  });

  test('envModels reads only SDLC_PROVIDER* keys from .env, strips quotes, and the shell wins', () => {
    const dir = tmp('sdlc-env-');
    expect(envModels(dir, {})).toEqual({});
    fs.writeFileSync(path.join(dir, '.env'), 'DATABASE_URL=postgres://x\nSDLC_PROVIDERS="openrouter"\nSDLC_PROVIDER_OPENROUTER_API_KEY=\'k-1\'\nSDLC_PROVIDER_X_MODELS=a\nADMIN_TOKEN=t\n');
    expect(envModels(dir, { SDLC_PROVIDER_X_MODELS: 'shell' })).toEqual({ SDLC_PROVIDERS: 'openrouter', SDLC_PROVIDER_OPENROUTER_API_KEY: 'k-1' });
    expect(brief(resolveProvider('openrouter/m', 'plan', menv({}, undefined, { SDLC_PROVIDERS: 'openrouter', SDLC_PROVIDER_OPENROUTER_ENDPOINT: 'https://e', SDLC_PROVIDER_OPENROUTER_API_KEY: 'k-1', SDLC_PROVIDER_OPENROUTER_MODELS: 'm' }))))
      .toBe('1|m|https://e|k-1|0');
  });

  test('providerEnv points claude at the endpoint and empties the Anthropic key', () => {
    expect(providerEnv(resolveProvider('opus', 'plan', menv({})))).toEqual({});
    expect(providerEnv(resolveProvider('openrouter/openai/gpt-5', 'plan', menv(PROVIDER_ENV)))).toEqual({
      ANTHROPIC_BASE_URL: 'https://gw.example/api', ANTHROPIC_AUTH_TOKEN: 'sk-secret-1', ANTHROPIC_API_KEY: '',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'openai/gpt-5', ANTHROPIC_SMALL_FAST_MODEL: 'openai/gpt-5',
    });
  });
});

describe('models in a run', () => {
  test('a custom provider reaches only the agent: bare model name, no --effort, its endpoint and key; status keeps the full name', async () => {
    const f = fixture();
    const seen: AgentRequest[] = [];
    // a stand-in spawn: records the request and answers like claude, without starting a process
    const spawnAgent = async (req: AgentRequest) => {
      seen.push(req);
      fs.writeFileSync(req.stdout, JSON.stringify({ type: 'result', subtype: 'success', result: 'ok', permission_denials: [] }));
      fs.writeFileSync(req.stderr, '');
      if (req.args[1].startsWith('You are a Requirements Agent')) fs.writeFileSync(path.join(f.dir, DOCS, 'questions.md'), '### Q1: x\n**Answer:**\n');
      return 0;
    };
    const r = await pipeline(f, { ...PROVIDER_ENV, MODEL_SPEC: 'openrouter/openai/gpt-5', ANTHROPIC_API_KEY: 'sk-ant-real' }, { spawnAgent });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain('   model=openrouter/openai/gpt-5 (provider without effort)');
    expect(r.stdout + r.stderr).not.toContain('sk-secret-1');
    expect(seen).toHaveLength(1);
    expect(seen[0].args.slice(2, 4)).toEqual(['--model', 'openai/gpt-5']);
    expect(seen[0].args).not.toContain('--effort');
    expect(seen[0].env).toMatchObject({ ANTHROPIC_BASE_URL: 'https://gw.example/api', ANTHROPIC_AUTH_TOKEN: 'sk-secret-1', ANTHROPIC_API_KEY: '' });
    expect(seen[0].cwd).toBe(fs.realpathSync(f.dir));
    expect(statusOf(f.dir).models.spec).toEqual({ model: 'openrouter/openai/gpt-5', effort: '', harness: 'claude', harnessModel: 'openrouter/openai/gpt-5' });
    expect(process.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  test('a bad model setting fails the run before any agent, with status failed and where it resumes', async () => {
    const f = fixture();
    const r = await pipeline(f, { EFFORT_REVIEW: 'extreme' }, { from: 'implement' });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe("ERROR: invalid effort 'extreme' for stage review (use low, medium, high, xhigh or max)\n");
    expect(r.calls).toEqual([]);
    expect(statusOf(f.dir)).toMatchObject({ slug: SLUG, state: 'failed', stage: '', resume_from: 'implement' });
    expect(r.stdout).toContain(`SDLC: ${SLUG} starting from implement`);
    expect(r.stdout).toContain('SDLC PIPELINE PAUSED / STOPPED AT: Setup (before Implement)');
  });
});

describe('prompts', () => {
  const prompts = (files: Record<string, string>) => {
    const dir = tmp('sdlc-prompts-');
    for (const [f, t] of Object.entries(files)) write(dir, f, t);
    return dir;
  };

  test('the tool rules are appended with their placeholders filled; {{CODE_SEARCH}} takes the guide, & kept as written', () => {
    const dir = prompts({ 'prompt-demo.md': 'Do {{SLUG}} in {{DOCS}}. {{CODE_SEARCH}} Then {{UNKNOWN}}.\n\n', 'parts/tools.md': 'Run only {{TEST_CMD}} or {{TEST_FILE_CMD}} <f>.\n' });
    const values = { SLUG: 's', DOCS: 'd', TEST_CMD: 'npm test', TEST_FILE_CMD: 'ai-sdlc-helper run --file' };
    expect(renderPrompt('demo', values, 'GRAFT & more', dir)).toBe('Do s in d. GRAFT & more Then {{UNKNOWN}}.\n\nRun only npm test or ai-sdlc-helper run --file <f>.');
    fs.rmSync(path.join(dir, 'parts/tools.md'));
    write(dir, 'parts/code-search.md', 'GREP-PART\n');
    expect(renderPrompt('demo', values, '', dir)).toBe('Do s in d. GREP-PART Then {{UNKNOWN}}.');
    fs.rmSync(path.join(dir, 'parts/code-search.md'));
    expect(errorOf(() => renderPrompt('demo', values, '', dir))).toBe(`ERROR: missing prompt part ${path.join(dir, 'parts/code-search.md')}`);
    expect(errorOf(() => renderPrompt('nope', values, '', dir))).toBe(`ERROR: missing prompt file ${path.join(dir, 'prompt-nope.md')}`);
  });

  test('a codex stage gets the shell tool rules; another harness, and a codex run without that part, gets the shared ones', () => {
    const dir = prompts({
      'prompt-demo.md': 'Do {{SLUG}}.\n',
      'parts/tools.md': 'Read with the Read tool.\n',
      'parts/tools.codex.md': "Read with the shell: '{{TEST_FILE_CMD}} <f>'.\n",
    });
    const values = { SLUG: 's', TEST_FILE_CMD: 'ai-sdlc-helper run --file' };
    expect(renderPrompt('demo', values, '', dir, '', 'codex')).toBe("Do s.\n\nRead with the shell: 'ai-sdlc-helper run --file <f>'.");
    expect(renderPrompt('demo', values, '', dir, '', 'claude')).toBe('Do s.\n\nRead with the Read tool.');
    fs.rmSync(path.join(dir, 'parts/tools.codex.md'));
    expect(renderPrompt('demo', values, '', dir, '', 'codex')).toBe('Do s.\n\nRead with the Read tool.');
  });

  test('every shipped stage prompt renders without a placeholder left', () => {
    const values = Object.fromEntries(['DOCS', 'LOG', 'TEST_DIR', 'TEST_CMD', 'TEST_FILE_CMD', 'RED_SHA', 'SLUG', 'TEST_FRAMEWORK', 'TEST_FILES', 'FETCH_CMD', 'LINT_NOTE', 'LINT_TESTS_NOTE', 'REVIEW_ROUND', 'REVIEW_FILE', 'REVIEW_FINDINGS', 'REVIEW_INPUTS', 'NEW_FILES', 'HANDOFF'].map(k => [k, `<${k}>`]));
    for (const st of ['spec', 'plan', 'red-tests', 'implement', 'test-repair', 'test-audit', 'review']) {
      expect(renderPrompt(st, values, 'GUIDE')).not.toMatch(/\{\{[A-Z_]+\}\}/);
      expect(renderPrompt(st, values, 'GUIDE', undefined, '', 'codex')).not.toMatch(/\{\{[A-Z_]+\}\}/);
    }
  });

  test('manual input: only the requested section, as binding input; nothing when the file, the section or its text is missing', () => {
    const dir = tmp('sdlc-mi-');
    expect(manualInput(dir, 'plan', 'src')).toBe('');
    fs.writeFileSync(path.join(dir, 'manual-inputs.md'), '## plan\nUse a queue.\n\n## implement\nKeep it small.\nNo new deps.\n\n## review\n   \n');
    const out = manualInput(dir, 'implement', 'server/__tests__');
    expect(out).toBe('\n\nMANUAL INPUT from the developer for this stage (binding; it cannot override the rule about editing server/__tests__/ or any other rule above):\nKeep it small.\nNo new deps.');
    expect(manualInput(dir, 'review', 'src')).toBe('');
    expect(manualInput(dir, 'spec', 'src')).toBe('');
  });
});

describe('status file', () => {
  test('one JSON line with the shell pipeline\'s fields, replaced on every write', () => {
    const file = path.join(tmp('sdlc-status-'), 'status.json');
    const s = new Status(file, 'alpha', 42);
    s.stage = 'Implement';
    s.attempt = '1/4';
    s.write();
    s.write();
    const text = fs.readFileSync(file, 'utf8');
    expect(text.split('\n')).toHaveLength(2);
    expect(JSON.parse(text)).toMatchObject({ slug: 'alpha', state: 'running', stage: 'Implement', attempt: '1/4', models: {}, pid: 42 });
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);
  });
});

describe('Finalise', () => {
  const sh = (dir: string, ...args: string[]) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  const put = (dir: string, f: string, text = 'x\n') => write(dir, f, text);
  function repo() {
    const dir = tmp('sdlc-finalise-');
    sh(dir, 'init', '-q');
    sh(dir, 'config', 'user.email', 't@t');
    sh(dir, 'config', 'user.name', 't');
    sh(dir, 'config', 'commit.gpgsign', 'false');
    sh(dir, 'config', 'core.hooksPath', '.git/hooks');
    put(dir, '.gitignore', '.env\nserver/.env\nDocs/backlog/*/logs/\n');
    put(dir, 'Docs/backlog/index.md', '- [ ] `alpha` - thing\n');
    put(dir, 'Docs/backlog/alpha/brief.md');
    put(dir, 'README.md', 'r\n');
    put(dir, 'dev.txt', 'dev\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'init');
    return dir;
  }
  const BASE = 'Docs/backlog/alpha/logs/baseline.json';
  const baseline = (dir: string) => snapshot(path.join(dir, BASE), { root: dir });
  const doFinalise = (dir: string) => {
    let out = '';
    const res = finalise({ git: new Git(dir), slug: 'alpha', docs: 'Docs/backlog/alpha', baseline: BASE, backlog: 'Docs/backlog/index.md', out: l => { out += `${l}\n`; }, err: l => { out += `${l}\n`; } });
    return { n: res.committed, out };
  };
  const log = (dir: string) => sh(dir, 'log', '--format=%s').stdout.trim().split('\n');

  test('commits changes anywhere in one feat commit, lists them in the body, and ticks the backlog in its own commit', () => {
    const dir = repo();
    baseline(dir);
    put(dir, 'scripts/new.sh');
    put(dir, 'README.md', 'changed\n');
    put(dir, 'server/a.js');
    const r = doFinalise(dir);
    expect(log(dir).slice(0, 2)).toEqual(['chore(backlog): mark alpha done', '[finalise] feat(alpha): implement per Docs/backlog/alpha/specs-1.md']);
    const body = sh(dir, 'log', '-2', '--format=%b').stdout;
    for (const f of ['scripts/new.sh', 'README.md', 'server/a.js']) expect(body).toContain(f);
    expect(sh(dir, 'status', '--porcelain').stdout).toBe('');
    expect(r.n).toBe(3);
    expect(r.out).toContain('DONE: alpha on ');
    expect(r.out).toContain('Committed 3 file(s), skipped 0 (see Docs/backlog/alpha/logs/finalise-skipped.md).');
  });

  test('files dirty or staged before the run stay as they were; .env.local is skipped and listed; new .env keys reach .env.example', () => {
    const dir = repo();
    put(dir, 'mine.txt', 'untracked\n');
    put(dir, 'dev.txt', 'modified\n');
    put(dir, 'staged.txt');
    sh(dir, 'add', 'staged.txt');
    put(dir, '.env', 'A=1\n');
    baseline(dir);
    put(dir, 'server/a.js');
    put(dir, 'server/.env.local', 'SECRET=1\n');
    put(dir, '.env', 'A=1\nTOKEN=topsecret\n');
    const r = doFinalise(dir);
    expect(sh(dir, 'status', '--porcelain').stdout.split('\n').filter(Boolean).sort()).toEqual([' M dev.txt', '?? mine.txt', '?? server/.env.local', 'A  staged.txt'].sort());
    expect(sh(dir, 'show', '--name-only', '--format=', 'HEAD~1').stdout).not.toContain('staged.txt');
    expect(read(dir, 'Docs/backlog/alpha/logs/finalise-skipped.md')).toBe('- server/.env.local: sensitive file\n');
    expect(r.out).toContain('Skipped:\n- server/.env.local: sensitive file\n');
    const example = sh(dir, 'show', 'HEAD~1:.env.example').stdout;
    expect(example).toContain('TOKEN=change-me');
    expect(example).not.toContain('topsecret');
  });

  test('warns with nothing to commit, with a slug missing from the backlog, and with a backlog file dirty at baseline', () => {
    let dir = repo();
    baseline(dir);
    let r = doFinalise(dir);
    expect(r.out).toContain('WARNING: nothing to commit');
    expect(log(dir).some(s => s.startsWith('feat('))).toBe(false);

    dir = repo();
    put(dir, 'Docs/backlog/index.md', '- [ ] `other` - x\n- [ ] `alpha-2` - y\n');
    sh(dir, 'commit', '-q', '-am', 'swap');
    baseline(dir);
    put(dir, 'server/a.js');
    r = doFinalise(dir);
    expect(r.out).toContain('WARNING: alpha not found in Docs/backlog/index.md; not ticked');
    expect(log(dir).some(s => s.startsWith('chore(backlog)'))).toBe(false);

    dir = repo();
    put(dir, 'Docs/backlog/index.md', '- [ ] `alpha` - thing\n# mine\n');
    baseline(dir);
    put(dir, 'server/a.js');
    r = doFinalise(dir);
    expect(read(dir, 'Docs/backlog/index.md')).toBe('- [x] `alpha` - thing\n# mine\n');
    expect(log(dir).some(s => s.startsWith('chore(backlog)'))).toBe(false);
    expect(r.out).toContain('WARNING: Docs/backlog/index.md had local changes before the run; ticked alpha but not committed');
  });

  test('a failing commit throws', () => {
    const dir = repo();
    baseline(dir);
    put(dir, 'server/a.js');
    fs.mkdirSync(path.join(dir, '.git/hooks'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    expect(() => doFinalise(dir)).toThrow(/git commit/);
  });
});

describe('auto-accept helpers', () => {
  test('isAutoAccept returns true for 1, true, yes, and false otherwise', () => {
    expect(isAutoAccept({ env: { SDLC_AUTO_ACCEPT: '1' } } as any)).toBe(true);
    expect(isAutoAccept({ env: { SDLC_AUTO_ACCEPT: 'true' } } as any)).toBe(true);
    expect(isAutoAccept({ env: { SDLC_AUTO_ACCEPT: 'yes' } } as any)).toBe(true);
    expect(isAutoAccept({ env: { SDLC_AUTO_ACCEPT: '0' } } as any)).toBe(false);
    expect(isAutoAccept({ env: { SDLC_AUTO_ACCEPT: 'false' } } as any)).toBe(false);
    expect(isAutoAccept({ env: {} } as any)).toBe(false);
  });

  test('the run output says what decided auto-accept', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-'));
    expect(spawnSync('git', ['init', '-q', root]).status).toBe(0);
    const run = (env: Record<string, string>) => ({ root, slug: 'a', env }) as any;
    expect(autoAcceptLine(run({ SDLC_AUTO_ACCEPT: '1' }), 'q.md')).toBe('   SDLC_AUTO_ACCEPT: auto-accepting suggestions in q.md');
    expect(autoAcceptLine(run({}), 'q.md')).toBe('');
    saveRunOptions(registryDir(root), 'a', { autoAccept: true });
    expect(autoAcceptLine(run({}), 'q.md')).toBe('   auto-accept on (saved for this run): auto-accepting suggestions in q.md');
    saveRunOptions(registryDir(root), 'a', { autoAccept: false });
    expect(autoAcceptLine(run({ SDLC_AUTO_ACCEPT: '1' }), 'q.md')).toContain('SDLC_AUTO_ACCEPT=1 is ignored');
    expect(autoAcceptLine(run({}), 'q.md')).toBe('');
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("the run's saved choice wins over the environment, and an unreadable one is an error", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-'));
    expect(spawnSync('git', ['init', '-q', root]).status).toBe(0);
    const run = (value: string) => ({ root, slug: 'a', env: { SDLC_AUTO_ACCEPT: value } }) as any;
    const reg = registryDir(root);
    expect(isAutoAccept(run('1'))).toBe(true);
    saveRunOptions(reg, 'a', { autoAccept: false });
    expect(isAutoAccept(run('1'))).toBe(false);
    saveRunOptions(reg, 'a', { autoAccept: true });
    expect(isAutoAccept(run('0'))).toBe(true);
    fs.writeFileSync(runOptionsFile(reg, 'a'), 'not json');
    expect(() => isAutoAccept(run('0'))).toThrow(/cannot read the saved run options/);
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('autoAcceptQuestions fills every Answer line with accept', () => {
    const qFile = path.join(tmp('sdlc-auto-'), 'questions.md');
    fs.mkdirSync(path.dirname(qFile), { recursive: true });
    fs.writeFileSync(qFile, '### Q1: Database\nWhich DB?\n**Suggested:** Postgres\n**Answer:**\n\n### Q2: Port\nWhich port?\n**Suggested:** 3000\n**Answer:**\n');
    autoAcceptQuestions(qFile);
    const content = fs.readFileSync(qFile, 'utf8');
    expect(content).toContain('### Q1: Database\nWhich DB?\n**Suggested:** Postgres\n**Answer:** accept');
    expect(content).toContain('### Q2: Port\nWhich port?\n**Suggested:** 3000\n**Answer:** accept');
  });
});

describe('failure reason reporting', () => {
  test('formatCheckFailures extracts failed tests and suite errors from tests.json', () => {
    const dir = tmp('sdlc-fail-');
    const log = path.join(dir, 'logs');
    fs.mkdirSync(log, { recursive: true });
    const testsJson = path.join(log, 'tests.json');
    fs.writeFileSync(testsJson, JSON.stringify({
      suiteErrors: [{ file: 'test/bad.test.ts', message: 'SyntaxError: Unexpected token' }],
      tests: [
        { file: 'test/a.test.ts', name: 'adds numbers', status: 'passed' },
        { file: 'test/b.test.ts', name: 'handles error', status: 'failed', message: 'AssertionError: expected 1 to be 2\n  at ...' },
      ],
    }));
    const ctx = { root: dir, log: 'logs', failLog: '' } as any;
    const fails = formatCheckFailures(ctx);
    expect(fails).toHaveLength(2);
    expect(fails[0]).toBe('ERROR: suite test/bad.test.ts failed to run: SyntaxError: Unexpected token');
    expect(fails[1]).toContain('FAIL: test/b.test.ts :: handles error (AssertionError: expected 1 to be 2)');
  });

  test('formatCheckFailures falls back to failLog when tests.json is missing or empty', () => {
    const dir = tmp('sdlc-fail-');
    const failFile = path.join(dir, 'test.err');
    fs.writeFileSync(failFile, 'FAIL: test/c.test.ts\nAssertionError: boom\n');
    const ctx = { root: dir, log: 'logs', failLog: 'test.err' } as any;
    const fails = formatCheckFailures(ctx);
    expect(fails).toContain('FAIL: test/c.test.ts');
  });
});
