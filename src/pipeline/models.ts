// Model and effort per stage, and the provider a "<provider>/<model>" name runs through: the user-level model registry
// first, then the SDLC_PROVIDER* variables (shell, then the project's .env).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { has } from '../util.js';
import { loadRegistry, resolvePath } from '../models/index.js';
import { ALL_EFFORTS, EFFORT_LEVELS, agentFor } from '../config/settings.js';
import { claudeModelProblem } from '../config/claude-models.js';
import type { HarnessModel } from './harness/types.js';
import { defaultRegistry, ownsModelIds } from './harness/registry.js';
import { AGENT_STAGES, SetupError, type AgentStage, type Ctx, type From } from './context.js';

/** The default "<model> <effort>" of each stage; MODEL_<STAGE>, EFFORT_<STAGE>, SDLC_MODEL and SDLC_EFFORT override it. */
export const STAGE_DEFAULTS: Record<AgentStage, { model: string; effort: string }> = {
  spec: { model: 'opus', effort: 'medium' },
  plan: { model: 'opus', effort: 'medium' },
  'red-tests': { model: 'sonnet', effort: 'medium' },
  implement: { model: 'sonnet', effort: 'medium' },
  'test-repair': { model: 'sonnet', effort: 'medium' },
  // a different model from Test repair, so the audit is independent
  'test-audit': { model: 'opus', effort: 'medium' },
  review: { model: 'opus', effort: 'medium' },
  // multi-model review (opt-in): each reviewer needs its own agent and model, and the summariser one that is none of theirs
  'review-2': { model: 'sonnet', effort: 'medium' },
  'review-3': { model: 'haiku', effort: 'medium' }, // the same as the summariser's by default: pick another agent or model for a third reviewer
  'review-4': { model: 'opus', effort: 'high' },
  'review-5': { model: 'sonnet', effort: 'high' },
  'review-summary': { model: 'haiku', effort: 'medium' },
  // only runs on a code or test conflict, where judging both sides' intent matters
  'resolve-conflicts': { model: 'opus', effort: 'medium' },
  // the independent reviewers of a resolution the agent doubts (3 by default, up to 5): each reviewer needs its own agent and model (the Claude agent has three: opus, sonnet, haiku), so more reviewers need other agents
  'resolve-review-1': { model: 'opus', effort: 'medium' },
  'resolve-review-2': { model: 'sonnet', effort: 'medium' },
  'resolve-review-3': { model: 'haiku', effort: 'medium' },
  'resolve-review-4': { model: 'sonnet', effort: 'medium' },
  'resolve-review-5': { model: 'opus', effort: 'medium' },
  'resolve-judge': { model: 'opus', effort: 'medium' },
};
export const EFFORTS: string[] = [...EFFORT_LEVELS];

/**
 * The SDLC_PROVIDER* keys of <root>/.env (quotes stripped) that the environment does not set. Only those keys are read;
 * the rest of .env never is.
 */
export function envModels(root: string, env: NodeJS.ProcessEnv): Record<string, string> {
  let text = '';
  try { text = fs.readFileSync(path.join(root, '.env'), 'utf8'); } catch { return {}; }
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (!/^SDLC_PROVIDER[^=]*=/.test(line)) continue;
    const k = line.slice(0, line.indexOf('='));
    if (!/^[A-Z0-9_]+$/.test(k)) continue;
    const v = line.slice(k.length + 1).replace(/^"|"$/g, '').replace(/^'|'$/g, '');
    if (!env[k]) out[k] = v;
  }
  return out;
}

/** The registry file the run reads (AI_SDLC_HELPER_MODELS_FILE, SDLC_MODELS_FILE, else the user-level models.json). */
export const registryFile = (env: NodeJS.ProcessEnv): string =>
  resolvePath({ env, platform: process.platform, home: env.HOME || os.homedir() }).read;

/** Fails when the registry file is broken, whatever models the stages use. */
export function registryCheck(file: string): void {
  try { loadRegistry(file); } catch (e) { throw new SetupError((e as Error).message); }
}

/** How a stage's model runs: through a custom provider (active) or Anthropic. */
export interface Provider {
  active: boolean;
  /** The name passed to --model. */
  model: string;
  endpoint: string;
  key: string;
  /** Whether --effort is passed. */
  effortFlag: boolean;
}

export interface ModelEnv {
  resolved?: Map<AgentStage, StageModel>;
  /** The shell environment. */
  env: NodeJS.ProcessEnv;
  /** SDLC_PROVIDER* keys from .env (see envModels). */
  fromFile?: Record<string, string>;
  registryFile: string;
  /** The project's model and effort for a stage (sdlc.config.json), below MODEL_<STAGE> and above SDLC_MODEL. */
  project?: (stage: AgentStage) => { harness?: string; model?: string; effort?: string };
  /** --model and --effort of the run: they win over everything, for every stage. */
  force?: { model?: string; effort?: string };
}

const provKey = (p: string) => p.toUpperCase().replace(/-/g, '_');

/**
 * The provider of <spec> for <stage>. A model without "/" is an Anthropic model. Throws SetupError on an unknown
 * provider, a missing endpoint or key, or a model the provider does not list.
 */
export function resolveProvider(spec: string, stage: string, { env, fromFile = {}, registryFile: file }: ModelEnv): Provider {
  if (!spec.includes('/')) return { active: false, model: spec, endpoint: '', key: '', effortFlag: true };
  const p = spec.slice(0, spec.indexOf('/'));
  const m = spec.slice(p.length + 1);
  let registry;
  try { registry = loadRegistry(file); } catch (e) { throw new SetupError(`ERROR: model registry: ${(e as Error).message}`); }
  if (has(registry.providers, p)) {
    const r = registry.providers[p];
    if (m.includes(',') || !r.models.includes(m)) {
      throw new SetupError(`ERROR: model '${m}' (stage ${stage}) is not in the registry models of provider '${p}' (allowed: ${r.models.join(',')})`);
    }
    const key = env[r.api_key_env] || '';
    if (!key) {
      throw new SetupError(`ERROR: provider '${p}' (stage ${stage}): key variable ${r.api_key_env} is not set in the environment (export it; .env is not read for a registry provider)`);
    }
    return { active: true, model: m, endpoint: r.endpoint, key, effortFlag: r.effort === true };
  }
  const value = (k: string) => env[k] || fromFile[k] || '';
  const known = value('SDLC_PROVIDERS').split(',').map(x => x.replace(/ /g, '')).includes(p);
  if (!known) throw new SetupError(`ERROR: model '${spec}' (stage ${stage}): provider '${p}' is not listed in SDLC_PROVIDERS (see .env.example)`);
  const K = provKey(p);
  const ep = value(`SDLC_PROVIDER_${K}_ENDPOINT`);
  const key = value(`SDLC_PROVIDER_${K}_API_KEY`);
  const models = value(`SDLC_PROVIDER_${K}_MODELS`);
  if (!ep || !key) throw new SetupError(`ERROR: provider '${p}' (stage ${stage}) needs SDLC_PROVIDER_${K}_ENDPOINT and SDLC_PROVIDER_${K}_API_KEY`);
  if (!`,${models.replace(/ /g, '')},`.includes(`,${m},`)) {
    throw new SetupError(`ERROR: model '${m}' (stage ${stage}) is not in SDLC_PROVIDER_${K}_MODELS (allowed: ${models || 'none'})`);
  }
  return { active: true, model: m, endpoint: ep, key, effortFlag: value(`SDLC_PROVIDER_${K}_EFFORT`) === 'yes' };
}

export interface StageModel { model: string; effort: string; provider: Provider }

/** The error for a stage that cannot run <spec>: the harness that owns it, and how to fix the setting. */
const harnessMismatch = (spec: string, stage: string, harness: string, owner: string): SetupError =>
  new SetupError(`ERROR: model '${spec}' belongs to the ${owner} harness; stage ${stage} runs on ${harness} (set agent.stages.${stage}.harness, or pick a ${harness} model)`);

/**
 * The model and effort of <stage>, and its provider. Highest first: the run's --model / --effort, MODEL_<STAGE> /
 * EFFORT_<STAGE>, the project's setting, SDLC_MODEL / SDLC_EFFORT, the stage default.
 *
 * The stage's harness decides what its model ids mean. A harness that owns its ids (every harness but claude) passes
 * them to its own CLI untouched; the claude harness resolves "<provider>/<model>" through a provider. A model that
 * another harness claims — "opencode/gemini-4-carbon" is OpenCode's — cannot run here: that is a setting to fix, not a
 * provider to look up, so it fails with both harnesses and the stage named.
 */
export function stageModel(stage: AgentStage, menv: ModelEnv): StageModel {
  return menv.resolved?.get(stage) ?? resolveStageModel(stage, menv, stageSettings(stage, menv));
}

function stageSettings(stage: AgentStage, menv: ModelEnv) {
  const up = stage.toUpperCase().replace(/-/g, '_');
  const proj = menv.project?.(stage) || {};
  const harness = defaultRegistry.get(proj.harness || 'claude') || defaultRegistry.get('claude')!;
  const configuredModel = menv.force?.model || menv.env[`MODEL_${up}`] || proj.model || menv.env.SDLC_MODEL;
  // The built-in efforts are Claude's, like the built-in model names: another agent uses its own default.
  const builtIn = ownsModelIds(harness) ? '' : STAGE_DEFAULTS[stage].effort;
  const effort = menv.force?.effort || menv.env[`EFFORT_${up}`] || proj.effort || menv.env.SDLC_EFFORT || builtIn;
  return { harness, configuredModel, effort };
}

function resolveStageModel(
  stage: AgentStage, menv: ModelEnv, { harness, configuredModel, effort }: ReturnType<typeof stageSettings>,
  listed?: HarnessModel[], warn?: (line: string) => void, from?: From,
): StageModel {
  const own = ownsModelIds(harness);
  // The built-in model names are Claude's: another agent with none set picks its own, and the run records none.
  const model = configuredModel || (own ? '' : STAGE_DEFAULTS[stage].model);
  const owner = defaultRegistry.ownerOf(model);
  if (owner && owner !== harness.id) throw harnessMismatch(model, stage, harness.id, owner);
  let known: HarnessModel | undefined;
  if (own && configuredModel) {
    if (listed?.length) {
      const byName = listed.filter(entry => entry.displayName === model);
      known = listed.find(entry => entry.id === model) || (byName.length === 1 ? byName[0] : undefined);
      if (!known) {
        if (byName.length > 1) throw new SetupError(`ERROR: model '${model}' (stage ${stage}) is offered by several ${harness.name} providers: name the provider-routed id (${byName.slice(0, 20).map(entry => entry.id).join(', ')})`);
        const also = from && from !== stage ? ` [a run from ${from} checks the later stages too]` : '';
        throw new SetupError(`ERROR: model '${model}' (stage ${stage}) is not supported by ${harness.name} (discovered: ${listed.slice(0, 20).map(entry => entry.id).join(', ')})${also}`);
      }
    } else if (!listed && !harness.catalogProblem?.()) {
      known = harness.cachedModel?.(model) ?? harness.catalog?.getCachedModel?.(model);
    }
  }
  const levels = own ? [...new Set([...ALL_EFFORTS, ...(known?.supportedEfforts || [])])] : [...EFFORT_LEVELS];
  if (effort && !levels.includes(effort)) throw new SetupError(`ERROR: invalid effort '${effort}' for stage ${stage} (use ${levels.slice(0, -1).join(', ')} or ${levels[levels.length - 1]})`);
  if (own) {
    const unsent = Boolean(effort) && !model && harness.effortNeedsModel === true;
    if (unsent) warn?.(`stage ${stage}: ${harness.name} takes effort '${effort}' only with a model; none is set, so it runs with its own defaults`);
    const none = harness.takesNoEffort?.(model) || known?.supportsEffort === false;
    const unsupported = Boolean(effort) && !unsent && (none || (known?.supportedEfforts !== undefined && !known.supportedEfforts.includes(effort)));
    if (unsupported) warn?.(`stage ${stage}: ${model} has no effort '${effort}' (supported: ${(!none && known?.supportedEfforts?.join(', ')) || 'none'}); it runs with the model's own default`);
    const omitted = unsent || unsupported;
    return { model, effort: omitted ? '' : effort, provider: { active: false, model, endpoint: '', key: '', effortFlag: true } };
  }
  if (!model.includes('/')) {
    const problem = claudeModelProblem(model, menv.env);
    if (problem) throw new SetupError(`ERROR: stage ${stage}: model ${problem}`);
  }
  const provider = resolveProvider(model, stage, menv);
  if (provider.effortFlag) return { model, effort, provider };
  if (effort && effort !== STAGE_DEFAULTS[stage].effort) warn?.(`stage ${stage}: the provider of ${model} takes no effort; '${effort}' is not sent`);
  return { model, effort: '', provider };
}

/** The model settings of a run: its environment, the project's settings and the run's --model / --effort. */
export const modelEnvOf = (ctx: Ctx): ModelEnv => ({
  env: ctx.env, fromFile: ctx.envModels, registryFile: ctx.registryFile,
  resolved: ctx.resolvedModels ??= new Map(),
  project: st => agentFor(ctx.config, st), force: ctx.force,
});

export const firstAgentStage = (from?: From): number => {
  if (!from) return 0;
  if (from === 'finalise') return AGENT_STAGES.indexOf('resolve-conflicts');
  const index = AGENT_STAGES.indexOf(from as AgentStage);
  return index >= 0 ? index : AGENT_STAGES.length;
};

/** Every stage's model and effort, for status.json; a bad value fails the run at the start. */
export function stageModels(menv: ModelEnv, from?: From): Record<string, { model: string; effort: string }> {
  registryCheck(menv.registryFile);
  const out: Record<string, { model: string; effort: string }> = {};
  for (const st of AGENT_STAGES.slice(firstAgentStage(from))) { const { model, effort } = stageModel(st, menv); out[st] = { model, effort }; }
  return out;
}

/** The models to check <configuredModel> against, listed once per agent; [] when its list could not be read. */
async function listedFor(
  harness: ReturnType<typeof stageSettings>['harness'], configuredModel: string | undefined, env: NodeJS.ProcessEnv,
  catalogs: Map<string, HarnessModel[]>, warn: (line: string) => void = () => {},
): Promise<HarnessModel[] | undefined> {
  if (!configuredModel || !ownsModelIds(harness)) return undefined;
  const known = catalogs.get(harness.id);
  if (known) return known;
  let listed = await harness.listModels(env);
  for (const warning of harness.catalogWarnings?.() || []) warn(`WARNING: ${warning}`);
  const problem = harness.catalogProblem?.();
  if (problem) {
    warn(`WARNING: could not list the models of ${harness.name} (${problem}): its models are not checked`);
    listed = [];
  }
  catalogs.set(harness.id, listed);
  return listed;
}

/** Validate harness-owned models against the live account/CLI catalog before the first stage starts. */
export async function validateStageCatalogs(menv: ModelEnv, from?: From, warn: (line: string) => void = () => {}): Promise<void> {
  const catalogs = new Map<string, HarnessModel[]>();
  const resolved = menv.resolved ??= new Map();
  for (const stage of AGENT_STAGES.slice(firstAgentStage(from))) {
    const settings = stageSettings(stage, menv);
    const { harness, configuredModel } = settings;
    const listed = await listedFor(harness, configuredModel, menv.env, catalogs, warn);
    resolved.set(stage, resolveStageModel(stage, menv, settings, listed, warn, from));
  }
}

/**
 * Why each stage (from <from>) would be refused, one line per distinct problem. <keys>: whether a custom provider's
 * endpoint and key must be there (starting a run) or not (saving settings).
 */
export async function stageProblems(menv: ModelEnv, { from, keys }: { from?: From; keys: boolean }): Promise<string[]> {
  const catalogs = new Map<string, HarnessModel[]>();
  const found = new Map<string, { line: string; more: number }>();
  for (const stage of AGENT_STAGES.slice(firstAgentStage(from))) {
    const settings = stageSettings(stage, menv);
    const { harness, configuredModel, effort } = settings;
    try {
      if (!keys && !ownsModelIds(harness) && configuredModel?.includes('/')) {
        const owner = defaultRegistry.ownerOf(configuredModel);
        if (owner && owner !== harness.id) throw harnessMismatch(configuredModel, stage, harness.id, owner);
        if (effort && !EFFORTS.includes(effort)) throw new SetupError(`ERROR: invalid effort '${effort}' for stage ${stage} (use ${EFFORTS.join(', ')})`);
        continue;
      }
      resolveStageModel(stage, menv, settings, await listedFor(harness, configuredModel, menv.env, catalogs), undefined, from);
    } catch (e) {
      if (!(e instanceof SetupError)) throw e;
      const same = e.message.split(stage).join('<stage>');
      const seen = found.get(same);
      if (seen) seen.more++; else found.set(same, { line: e.message, more: 0 });
    }
  }
  return [...found.values()].map(({ line, more }) => (more ? `${line} (and ${more} more stage${more > 1 ? 's' : ''})` : line));
}

/** The claude flags for a stage's model. */
export const modelFlags = ({ effort, provider }: StageModel): string[] =>
  [...(provider.model ? ['--model', provider.model] : []), ...(provider.effortFlag && effort ? ['--effort', effort] : [])];

/**
 * The environment the agent of a custom provider runs with: its endpoint and key, with ANTHROPIC_API_KEY emptied so a real
 * Anthropic key is never sent to a third-party endpoint. Only the agent's process gets it.
 */
export const providerEnv = (p: Provider): Record<string, string> => (p.active ? {
  ANTHROPIC_BASE_URL: p.endpoint, ANTHROPIC_AUTH_TOKEN: p.key, ANTHROPIC_API_KEY: '',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: p.model, ANTHROPIC_SMALL_FAST_MODEL: p.model,
} : {});
